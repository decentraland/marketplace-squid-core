import { Network } from "@dcl/schemas";
import { getCategory } from "../common/utils/category";
import { EthereumInMemoryState } from "./types";
import { Category } from "../model";
import { getAddresses } from "../common/utils/addresses";
import { functions as marketplaceFunctions } from "../abi/Marketplace";
import { functions as bidFunctions } from "../abi/ERC721Bid";
import { Context } from "./processor";
import { BlockData } from "./processor";
import { createFeeCache } from "../common/utils/feeCache";
import { Contract as OffChainMarketplaceContract } from "../abi/DecentralandMarketplaceEthereum";

export const getBatchInMemoryState: () => EthereumInMemoryState = () => ({
  transfers: new Map(),
  collectionIds: new Set(),
  mints: new Map(),
  itemIds: new Map(),
  tokenIds: new Map(),
  landTokenIds: new Set(),
  estateTokenIds: new Set(),
  ensTokenIds: new Set(),
  accountIds: new Set(),
  analyticsIds: new Set(),
  transferEvents: new Map(),
  estateEvents: [],
  parcelEvents: [],
  ensEvents: [],
  markteplaceEvents: [],
  bidIds: new Set(),
});

export const addEventToStateIdsBasedOnCategory = (
  nftAddress: string,
  assetId: bigint,
  {
    landTokenIds,
    estateTokenIds,
    ensTokenIds,
    tokenIds,
  }: Pick<
    EthereumInMemoryState,
    "landTokenIds" | "estateTokenIds" | "ensTokenIds" | "tokenIds"
  >
) => {
  const category = getCategory(Network.ETHEREUM, nftAddress);
  if (category === Category.parcel) {
    landTokenIds.add(assetId);
  } else if (category === Category.estate) {
    estateTokenIds.add(assetId);
  } else if (category === Category.ens) {
    ensTokenIds.add(assetId);
  } else {
    tokenIds.set(nftAddress, [...(tokenIds.get(nftAddress) || []), assetId]);
  }
};

export type OffChainMarketplaceContractData = { feeRate: bigint | undefined };

/**
 * Fee rate per emitting marketplace, lowercased. A rate is all a sale needs from it here: the
 * contract has no royalties at all (`royaltiesRate()` reverts), and while it does report a
 * `feeCollector()`, the Ethereum trackSale never fills the Sale's collector column the way Polygon's
 * does. Staging is shared with the Polygon processor — see common/utils/feeCache.
 */
const offChainMarketplaceFeeCache = createFeeCache<OffChainMarketplaceContractData>(
  () => ({ feeRate: undefined }),
  (base, patch) => ({ feeRate: patch.feeRate ?? base.feeRate })
);

export const beginOffChainMarketplaceFeeBatch = (fromBlock: number) =>
  offChainMarketplaceFeeCache.begin(fromBlock);

export const endOffChainMarketplaceFeeBatch = (toBlock: number) =>
  offChainMarketplaceFeeCache.end(toBlock);

/** Empties the committed cache and any open or pending batch. For tests. */
export const resetOffChainMarketplaceContractData = () =>
  offChainMarketplaceFeeCache.reset();

export const setOffChainMarketplaceFeeRate = (
  marketplaceAddress: string,
  value: bigint
) => offChainMarketplaceFeeCache.write(marketplaceAddress, { feeRate: value });

/**
 * The fee rate of an off-chain marketplace, read from chain ONCE per contract and kept current from
 * that contract's own FeeRateUpdated events. Resolved by the emitting address because each deployed
 * version keeps its own.
 *
 * The read targets the block BEFORE the trade's. State at N is post-block, so a rate update later in
 * N would otherwise price a trade earlier in it. Updates earlier in N have already been replayed by
 * the time the trade is handled, so a rate that is still missing is one nothing changed before it.
 *
 * Deliberately not wrapped in try/catch: the value lands in a Sale's money column, so recording a
 * sale with no fee is worse than not recording it. Note what a throw costs HERE though, because it is
 * not what it costs on Polygon: this handler wraps its whole body in a catch that logs, so the throw
 * is swallowed, the store commits what it had, and the processor moves on. The rest of the batch is
 * skipped and never replayed. Making it propagate is a change to the handler, not to this read.
 */
export const getOffChainMarketplaceFeeRate = async (
  ctx: Context,
  block: BlockData,
  marketplaceAddress: string
): Promise<bigint> => {
  const cached = offChainMarketplaceFeeCache.view(marketplaceAddress).feeRate;
  if (cached !== undefined) {
    return cached;
  }
  const contract = new OffChainMarketplaceContract(
    ctx,
    { ...block.header, height: block.header.height - 1 },
    marketplaceAddress
  );
  const feeRate = await contract.feeRate();
  setOffChainMarketplaceFeeRate(marketplaceAddress, feeRate);
  return feeRate;
};

export type SaleFees = { ownerCutPerMillion: bigint; owner: string };
const saleFees = new Map<string, Promise<SaleFees>>();

type ViewFunction<T> = { encode(args: {}): string; decodeResult(result: string): T };

/**
 * A view call on the block a sale's log came from, named by its hash (EIP-1898) rather than its
 * height: near the unfinalized tip, a node asked by height can answer from another branch. A node
 * that does not hold that block, or no longer as canonical, fails the call, so the batch is retried.
 */
async function callAtBlock<T>(
  ctx: Context,
  block: BlockData,
  address: string,
  func: ViewFunction<T>
): Promise<T> {
  const result: string = await ctx._chain.client.call("eth_call", [
    { to: address, data: func.encode({}) },
    { blockHash: block.header.hash, requireCanonical: true },
  ]);
  return func.decodeResult(result);
}

/**
 * Whether a call failed because the contract's execution reverted: the EVM's revert code, or a node
 * that answers a revert as "execution reverted" under a generic code. Not a block that was reverted,
 * a missing state or a connection problem, which a retry can get past.
 */
function isRevert(error: unknown): boolean {
  const { name, code, message } = (error ?? {}) as {
    name?: string;
    code?: number;
    message?: string;
  };
  return (
    name === "RpcError" &&
    (code === 3 || /^execution reverted\b/i.test(message ?? ""))
  );
}

/**
 * The cut a Marketplace or ERC721Bid sale pays and the owner who collects it, as the subgraphs read
 * them: the contract's ownerCutPerMillion() and owner() at the sale's block. Read for that block
 * rather than followed through events, so the same block gets the same values whether this process
 * has run since earlier blocks, has just started, or processes it again after a reorg. Kept per
 * block hash, as a block can hold several sales; a failed read is not kept, so the next try reads
 * again.
 */
export const getSaleFees = (
  ctx: Context,
  block: BlockData,
  contract: "Marketplace" | "ERC721Bid"
): Promise<SaleFees> => {
  const addresses = getAddresses(Network.ETHEREUM);
  const key = `${contract}-${block.header.hash}`;
  let fees = saleFees.get(key);
  if (!fees) {
    if (saleFees.size >= 1000) saleFees.clear();
    const address =
      contract === "ERC721Bid" ? addresses.ERC721Bid : addresses.Marketplace;
    const functions = contract === "ERC721Bid" ? bidFunctions : marketplaceFunctions;
    fees = (async () => {
      const [ownerCutPerMillion, owner] = await Promise.all([
        callAtBlock(ctx, block, address, functions.ownerCutPerMillion).catch(
          (error) => {
            // The marketplace subgraph takes a cut the contract reverts on as none. Any other
            // failure is the node's, and the cut it would hide is real.
            if (contract === "Marketplace" && isRevert(error)) return BigInt(0);
            throw error;
          }
        ),
        callAtBlock(ctx, block, address, functions.owner),
      ]);
      return { ownerCutPerMillion, owner };
    })();
    saleFees.set(key, fees);
    fees.catch(() => saleFees.delete(key));
  }
  return fees;
};
