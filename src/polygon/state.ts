import { ChainId, Network } from "@dcl/schemas";
import { PolygonInMemoryState } from "./types";
import { Sale } from "../model";
import { getAddresses } from "../common/utils/addresses";
import { createFeeCache } from "../common/utils/feeCache";
import { Contract as MarketplaceContract } from "./abi/Marketplace";
import { Contract as MarketplaceV2Contract } from "./abi/MarketplaceV2";
import { Contract as OffChainMarketplaceContract } from "./abi/DecentralandMarketplacePolygon";
import { Contract as CollectionStoreContract } from "./abi/CollectionStore";
import { Contract as ERC721BidV2Contract } from "./abi/ERC721BidV2";
import { Block, Context } from "./processor";

const chainId = +(process.env.POLYGON_CHAIN_ID || ChainId.MATIC_MAINNET);

export const getBatchInMemoryState: () => PolygonInMemoryState = () => ({
  curations: new Map(),
  mints: new Map(),
  transfers: new Map(),
  transferGiftCandidates: new Map(),
  sales: new Map<string, Sale>(),
  squidRouterOrders: new Map(),
  // ids
  tokenIds: new Map(),
  accountIds: new Set(),
  collectionIds: new Set(),
  analyticsIds: new Set(),
  itemDayDataIds: new Set(),
  bidIds: new Set(),
  consumedIssueLogs: new Set(),
  itemIds: new Map(),
  // events
  transferEvents: new Map(),
  collectionFactoryEvents: [],
  events: [],
  committeeEvents: [],
  rarityEvents: [],
});

export type StoreContractData = {
  fee: bigint | undefined;
  feeOwner: string | undefined;
};

export type MarketplaceContractData = {
  ownerCutPerMillion: bigint | undefined;
  owner: string | undefined;
};

/** The fee configuration MarketplaceV2 and BidV2 each charge a sale with. */
export type FeesCollectorContractData = {
  feesCollectorCutPerMillion: bigint | undefined;
  feesCollector: string | undefined;
  royaltiesCutPerMillion: bigint | undefined;
};

export type MarketplaceV2ContractData = FeesCollectorContractData;

export type BidContractData = {
  ownerCutPerMillion: bigint | undefined;
  owner: string | undefined;
};

export type BidV2ContractData = FeesCollectorContractData;

export let marketplaceContractData: MarketplaceContractData = {
  ownerCutPerMillion: undefined,
  owner: undefined,
};

export type OffChainMarketplaceContractData = {
  feeCollector: string | undefined;
  feeRate: bigint | undefined;
  royaltiesRate: bigint | undefined;
};

/**
 * Fee configuration per emitting marketplace, lowercased: every deployed version keeps its own, and
 * V3 on Polygon collects into a different Safe than V1/V2. The three-tier staging behind this is
 * shared with the Ethereum processor — see common/utils/feeCache.
 */
const offChainMarketplaceFeeCache = createFeeCache<OffChainMarketplaceContractData>(
  () => ({ feeCollector: undefined, feeRate: undefined, royaltiesRate: undefined }),
  (base, patch) => ({
    feeCollector: patch.feeCollector ?? base.feeCollector,
    feeRate: patch.feeRate ?? base.feeRate,
    royaltiesRate: patch.royaltiesRate ?? base.royaltiesRate,
  })
);

/**
 * The store's fee and fee owner, which every primary sale records. One entry, staged like the
 * marketplaces' so a failed batch cannot leave a later fee behind for its retry.
 */
const STORE = "store";
const storeFeeCache = createFeeCache<StoreContractData>(
  () => ({ fee: undefined, feeOwner: undefined }),
  (base, patch) => ({
    fee: patch.fee ?? base.fee,
    feeOwner: patch.feeOwner ?? base.feeOwner,
  })
);

/**
 * MarketplaceV2's and BidV2's fee configuration, keyed by contract address, lowercased. Every order and
 * bid sale records the fees collector, its cut and the royalties cut in force when it happened, so the
 * values are kept current from the contracts' own update events, staged like the others.
 */
const feesCollectorFeeCache = createFeeCache<FeesCollectorContractData>(
  () => ({
    feesCollectorCutPerMillion: undefined,
    feesCollector: undefined,
    royaltiesCutPerMillion: undefined,
  }),
  (base, patch) => ({
    feesCollectorCutPerMillion:
      patch.feesCollectorCutPerMillion ?? base.feesCollectorCutPerMillion,
    feesCollector: patch.feesCollector ?? base.feesCollector,
    royaltiesCutPerMillion: patch.royaltiesCutPerMillion ?? base.royaltiesCutPerMillion,
  })
);

/** Opens a batch on every fee cache: the marketplaces', the store's, and MarketplaceV2's and BidV2's. */
export const beginFeeBatch = (fromBlock: number) => {
  offChainMarketplaceFeeCache.begin(fromBlock);
  storeFeeCache.begin(fromBlock);
  feesCollectorFeeCache.begin(fromBlock);
};

/** Ends a batch on every fee cache, parking its writes until a later batch starts past `toBlock`. */
export const endFeeBatch = (toBlock: number) => {
  offChainMarketplaceFeeCache.end(toBlock);
  storeFeeCache.end(toBlock);
  feesCollectorFeeCache.end(toBlock);
};

/** Empties MarketplaceV2's and BidV2's cache and any open or pending batch. For tests. */
export const resetFeesCollectorContractData = () => feesCollectorFeeCache.reset();

/** Empties the committed cache and any open or pending batch. For tests. */
export const resetOffChainMarketplaceContractData = () =>
  offChainMarketplaceFeeCache.reset();

/** Empties the store's cache and any open or pending batch. For tests. */
export const resetStoreContractData = () => storeFeeCache.reset();

const writeOffChainMarketplaceContractData = (
  marketplaceAddress: string,
  patch: Partial<OffChainMarketplaceContractData>
) => offChainMarketplaceFeeCache.write(marketplaceAddress, patch);

export const getOffChainMarketplaceContractData = async (
  ctx: Context,
  block: Block,
  marketplaceAddress: string
): Promise<{ feeCollector: string; feeRate: bigint; royaltiesRate: bigint }> => {
  let { feeCollector, feeRate, royaltiesRate } =
    offChainMarketplaceFeeCache.view(marketplaceAddress);
  if (
    feeCollector === undefined ||
    feeRate === undefined ||
    royaltiesRate === undefined
  ) {
    console.log(
      `INFO: Fetching marketplace contract data for ${marketplaceAddress} for first time`
    );
    // Read the block BEFORE the trade's. State at N is post-block, so a fee update later in N would
    // leak into a trade earlier in it. Updates earlier in N have already been replayed into the
    // fields that are present, so the missing ones are exactly those nothing changed before this trade.
    const c = new OffChainMarketplaceContract(
      ctx,
      { ...block, height: block.height - 1 },
      marketplaceAddress
    );
    const [chainFeeCollector, chainFeeRate, chainRoyaltiesRate] = await Promise.all([
      c.feeCollector(),
      c.feeRate(),
      c.royaltiesRate(),
    ]);
    feeCollector ??= chainFeeCollector;
    feeRate ??= chainFeeRate;
    royaltiesRate ??= chainRoyaltiesRate;
    writeOffChainMarketplaceContractData(marketplaceAddress, {
      feeCollector,
      feeRate,
      royaltiesRate,
    });
  }
  return { feeCollector, feeRate, royaltiesRate };
};

export const setOffChainMarketplaceFeeCollector = (
  marketplaceAddress: string,
  value: string
) => {
  writeOffChainMarketplaceContractData(marketplaceAddress, { feeCollector: value });
};

export const setOffChainMarketplaceFeeRate = (
  marketplaceAddress: string,
  value: bigint
) => {
  writeOffChainMarketplaceContractData(marketplaceAddress, { feeRate: value });
};

export const setOffChainMarketplaceRoyaltiesRate = (
  marketplaceAddress: string,
  value: bigint
) => {
  writeOffChainMarketplaceContractData(marketplaceAddress, { royaltiesRate: value });
};

// CollectionStore contract creation blocks
const START_BLOCK_COLLECTION_STORE: Record<number, number> = {
  [ChainId.MATIC_AMOY]: 5706656, // Same as MarketplaceV2 for testnet
  [ChainId.MATIC_MAINNET]: 15202567,
};

/**
 * The store's fee configuration in force for a sale in `block`. Once seeded, SetFee and SetFeeOwner keep
 * it current, replayed in log order by the batch's second pass (utils/feeUpdates).
 *
 * A cold cache is seeded from the block BEFORE the sale's: state at N is post-block, so an update later
 * in N would leak into a sale earlier in it. Updates earlier in N have already been replayed into the
 * fields that are present, so the missing ones are exactly those nothing changed before this sale.
 * A failed read throws, failing the batch so it is retried: carrying on would skip the sale for good.
 * Before the store exists there is nothing to read and no store sale, so the fields stay undefined.
 */
export const getStoreContractData = async (
  ctx: Context,
  block: Block
): Promise<StoreContractData> => {
  let { fee, feeOwner } = storeFeeCache.view(STORE);
  if (
    (fee === undefined || feeOwner === undefined) &&
    block.height - 1 >= START_BLOCK_COLLECTION_STORE[chainId]
  ) {
    console.log("INFO: Fetching store contract data for first time");
    const addresses = getAddresses(Network.MATIC);
    const storeContract = new CollectionStoreContract(
      ctx,
      { ...block, height: block.height - 1 },
      addresses.CollectionStore
    );
    const [chainFee, chainFeeOwner] = await Promise.all([
      storeContract.fee(),
      storeContract.feeOwner(),
    ]).catch((e) => {
      // Rethrown so the batch retries. Logged with the height so an RPC that cannot serve this
      // historical state shows up as the same block failing again, not as a silent stall.
      console.log(
        `ERROR: could not read store contract data at block ${block.height - 1}: ${e.message}`
      );
      throw e;
    });
    fee ??= chainFee;
    feeOwner ??= chainFeeOwner;
    storeFeeCache.write(STORE, { fee, feeOwner });
  }
  return { fee, feeOwner };
};

const START_BLOCK_MARKETPLACEV1: Record<number, number> = {
  [ChainId.MATIC_AMOY]: 14517370,
  [ChainId.MATIC_MAINNET]: 15202000,
};

export const getMarketplaceContractData = async (
  ctx: Context,
  block: Block
) => {
  const contractStartingBlock = START_BLOCK_MARKETPLACEV1[chainId];
  
  // Only fetch if contract exists at this block height (and only on mainnet)
  if (
    chainId === ChainId.MATIC_MAINNET && // there's no contract for AMOY
    (marketplaceContractData.ownerCutPerMillion === undefined ||
      marketplaceContractData.owner === undefined) &&
    block.height >= contractStartingBlock
  ) {
    console.log("INFO: Fetching Marketplace v1 contract data for first time");
    const addresses = getAddresses(Network.MATIC);
    const c = new MarketplaceContract(ctx, block, addresses.Marketplace);
    try {
      marketplaceContractData.ownerCutPerMillion = await c.ownerCutPerMillion();
      marketplaceContractData.owner = await c.owner();
    } catch (e: any) {
      console.log(`WARN: could not fetch marketplace contract data: ${e.message}`);
    }
  }
  return marketplaceContractData;
};

const START_BLOCK_MARKETPLACEV2: Record<number, number> = {
  [ChainId.MATIC_AMOY]: 5706656,
  [ChainId.MATIC_MAINNET]: 22514900,
};

/** The reads behind a cold seed, which MarketplaceV2 and BidV2 both answer. */
type FeesCollectorContract = {
  feesCollectorCutPerMillion(): Promise<bigint>;
  feesCollector(): Promise<string>;
  royaltiesCutPerMillion(): Promise<bigint>;
};

/**
 * A contract's fee configuration in force for a sale in `block`. Once seeded, FeesCollectorSet,
 * ChangedFeesCollectorCutPerMillion and ChangedRoyaltiesCutPerMillion keep it current, replayed in log
 * order by the batch's second pass (utils/feeUpdates).
 *
 * A cold cache is seeded from the block BEFORE the sale's: state at N is post-block, so an update later
 * in N would leak into a sale earlier in it. Updates earlier in N have already been replayed into the
 * fields that are present, so the missing ones are exactly those nothing changed before this sale.
 * A sale in the contract's start block itself reads that block, since there may be no state before it
 * to read (BidV2's start block is the one it was deployed in).
 * A failed read throws, failing the batch so it is retried: carrying on would skip the sale for good.
 * Before the start block there is nothing to read and no sale, so the fields stay undefined.
 */
const getFeesCollectorContractData = async (
  name: string,
  contractAddress: string,
  startBlock: number,
  connect: (block: Block) => FeesCollectorContract,
  block: Block
): Promise<FeesCollectorContractData> => {
  let { feesCollectorCutPerMillion, feesCollector, royaltiesCutPerMillion } =
    feesCollectorFeeCache.view(contractAddress);
  if (
    (feesCollectorCutPerMillion === undefined ||
      feesCollector === undefined ||
      royaltiesCutPerMillion === undefined) &&
    block.height >= startBlock
  ) {
    console.log(`INFO: Fetching ${name} contract data for first time`);
    const readAt = Math.max(block.height - 1, startBlock);
    const c = connect({ ...block, height: readAt });
    const [chainCut, chainCollector, chainRoyaltiesCut] = await Promise.all([
      c.feesCollectorCutPerMillion(),
      c.feesCollector(),
      c.royaltiesCutPerMillion(),
    ]).catch((e) => {
      // Rethrown so the batch retries. Logged with the height so an RPC that cannot serve this
      // historical state shows up as the same block failing again, not as a silent stall.
      console.log(
        `ERROR: could not read ${name} contract data at block ${readAt}: ${e.message}`
      );
      throw e;
    });
    feesCollectorCutPerMillion ??= chainCut;
    feesCollector ??= chainCollector;
    royaltiesCutPerMillion ??= chainRoyaltiesCut;
    feesCollectorFeeCache.write(contractAddress, {
      feesCollectorCutPerMillion,
      feesCollector,
      royaltiesCutPerMillion,
    });
  }
  return { feesCollectorCutPerMillion, feesCollector, royaltiesCutPerMillion };
};

/** MarketplaceV2's fee configuration in force for an order sale in `block`. */
export const getMarketplaceV2ContractData = (
  ctx: Context,
  block: Block
): Promise<MarketplaceV2ContractData> => {
  const { MarketplaceV2 } = getAddresses(Network.MATIC);
  return getFeesCollectorContractData(
    "marketplace v2",
    MarketplaceV2,
    START_BLOCK_MARKETPLACEV2[chainId],
    (at) => new MarketplaceV2Contract(ctx, at, MarketplaceV2),
    block
  );
};

const START_BLOCK_BIDV2: Record<number, number> = {
  [ChainId.MATIC_AMOY]: 5706662,
  [ChainId.MATIC_MAINNET]: 22913743,
};

/** BidV2's fee configuration in force for a bid sale in `block`. */
export const getBidV2ContractData = (
  ctx: Context,
  block: Block
): Promise<BidV2ContractData> => {
  const { BidV2 } = getAddresses(Network.MATIC);
  return getFeesCollectorContractData(
    "bid v2",
    BidV2,
    START_BLOCK_BIDV2[chainId],
    (at) => new ERC721BidV2Contract(ctx, at, BidV2),
    block
  );
};

/** Records a FeesCollectorSet from MarketplaceV2 or BidV2. */
export const setFeesCollector = (contractAddress: string, value: string) => {
  feesCollectorFeeCache.write(contractAddress, { feesCollector: value });
};

/** Records a ChangedFeesCollectorCutPerMillion from MarketplaceV2 or BidV2. */
export const setFeesCollectorCutPerMillion = (contractAddress: string, value: bigint) => {
  feesCollectorFeeCache.write(contractAddress, { feesCollectorCutPerMillion: value });
};

/** Records a ChangedRoyaltiesCutPerMillion from MarketplaceV2 or BidV2. */
export const setRoyaltiesCutPerMillion = (contractAddress: string, value: bigint) => {
  feesCollectorFeeCache.write(contractAddress, { royaltiesCutPerMillion: value });
};

export const setStoreFee = (fee: bigint) => {
  storeFeeCache.write(STORE, { fee });
};

export const setStoreFeeOwner = (feeOwner: string) => {
  storeFeeCache.write(STORE, { feeOwner });
};
