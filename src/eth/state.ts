import { Network } from "@dcl/schemas";
import { getCategory } from "../common/utils/category";
import { EthereumInMemoryState } from "./types";
import { Category } from "../model";
import { getAddresses } from "../common/utils/addresses";
import { Contract as MarketplaceContract } from "../abi/Marketplace";
import { Contract as ERC721BidContract } from "../abi/ERC721Bid";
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

/**
 * The cut a Marketplace or ERC721Bid sale pays and the owner who collects it, as the subgraphs read
 * them: the contract's ownerCutPerMillion() and owner() at the sale's block. Read for that block
 * rather than followed through events, so the same block gets the same values whether this process
 * has run since earlier blocks, has just started, or processes it again after a reorg. Kept per
 * block hash, as a block can hold several sales.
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
    fees =
      contract === "ERC721Bid"
        ? (async () => {
            const c = new ERC721BidContract(ctx, block.header, addresses.ERC721Bid);
            const [ownerCutPerMillion, owner] = await Promise.all([c.ownerCutPerMillion(), c.owner()]);
            return { ownerCutPerMillion, owner };
          })()
        : (async () => {
            const c = new MarketplaceContract(ctx, block.header, addresses.Marketplace);
            // The marketplace subgraph takes a cut it cannot read as none.
            const [ownerCutPerMillion, owner] = await Promise.all([
              c.ownerCutPerMillion().catch(() => BigInt(0)),
              c.owner(),
            ]);
            return { ownerCutPerMillion, owner };
          })();
    saleFees.set(key, fees);
    fees.catch(() => saleFees.delete(key));
  }
  return fees;
};
