import { assertNotNull } from "@subsquid/util-internal";
import { portalSource } from "../common/utils/portal";
import { DataSourceBuilder, FieldSelection } from "@subsquid/evm-stream";
import * as evmObjects from "@subsquid/evm-objects";
import { RpcClient } from "@subsquid/rpc-client";
import {
  RPC_RETRY_ATTEMPTS,
  RPC_RETRY_SCHEDULE,
  retryWhenStateUnavailable,
} from "../common/utils/rpcRetry";
import { createLogger, Logger } from "@subsquid/logger";
import { Store } from "@subsquid/typeorm-store";
import { ChainId, Network } from "@dcl/schemas";
import * as CollectionFactoryABI from "./abi/CollectionFactory";
import * as RaritiesWithOracleABI from "./abi/RaritiesWithOracle";
import * as CollectionFactoryV3ABI from "./abi/CollectionFactoryV3";
import * as MarketplaceABI from "./abi/Marketplace";
import * as BidABI from "./abi/ERC721Bid";
import * as MarketplaceV2ABI from "./abi/MarketplaceV2";
import * as CommitteeABI from "./abi/Committee";
import * as CollectionV2ABI from "./abi/CollectionV2";
import * as RaritiesABI from "./abi/Rarity";
import * as CollectionManagerABI from "./abi/CollectionManager";
import * as CollectionStoreABI from "./abi/CollectionStore";
import * as OffChainMarketplace from "./abi/DecentralandMarketplacePolygon";
import * as OffChainMarketplaceV3 from "./abi/DecentralandMarketplacePolygonV3";
import * as CreditsManagerABI from "./abi/CreditsManager";
import * as SpokeABI from "../abi/Spoke";
import { getBlockRange } from "../config";
import { getAddresses } from "../common/utils/addresses";
import { Null } from "../common/utils/constants";
import { loadCollections } from "./utils/loaders";
import { startBlockByNetwork } from "./addresses/startBlocks";

const addresses = getAddresses(Network.MATIC);
// Every off-chain marketplace version deployed on this network. An empty `address` filter means ANY
// address, so a network with none of them would turn the fee subscription into a chain-wide firehose
// for three generic signatures. That cannot happen on either supported network, which is why this
// throws rather than falling back: it is a wiring mistake, not a runtime condition.
const offChainMarketplaceAddresses = [
  addresses.OffChainMarketplace,
  addresses.OffChainMarketplaceV2,
  addresses.OffChainMarketplaceV3,
].filter((address) => address !== Null);
if (offChainMarketplaceAddresses.length === 0) {
  throw new Error(
    "No off-chain marketplace address is configured for this network; the fee subscription would match every contract"
  );
}
const chainId = process.env.POLYGON_CHAIN_ID || ChainId.MATIC_MAINNET;

// SQD Network Portal dataset (replaces the deprecated v2 archive gateway). See portalSource for
// why this is the shared endpoint and not the public one.
const PORTAL_DATASET = `polygon-${
  chainId == ChainId.MATIC_MAINNET ? "mainnet" : "amoy-testnet"
}`;
const RPC_ENDPOINT = process.env.RPC_ENDPOINT_POLYGON;
const collections = loadCollections();

// Field selection for the Portal stream. Portal fetches ONLY these fields — unlike
// the v2 gateway it does not merge a default set — so anything a handler reads must
// be listed here (required fields like log topic indices are always present).
export const fields = {
  block: { timestamp: true },
  log: { address: true, topics: true, data: true, transactionHash: true },
  transaction: { hash: true, from: true, to: true, input: true },
} satisfies FieldSelection;
export type Fields = typeof fields;

// RPC client for contract-state reads (owner(), the collection multicall, rarities,
// item/store data). Portal only ingests logs/blocks; eth_call still goes through the
// RPC endpoint, so Portal (data) and RPC (state) run as two independent channels.
// 100 req/s, not 10. Below block 25_770_160 Multicall3 does not exist on Polygon, so every
// collection created before it costs a handful of individual eth_calls (see
// fetchCollectionDataDirect). At 10 req/s that throttle alone was 50s of a 65s batch during a
// from-scratch reindex — more than the DB reads and writes put together. Measured against
// rpc.decentraland.org: 100 concurrent eth_calls complete in ~356ms with no errors.
export const rpc = new RpcClient({
  url: assertNotNull(RPC_ENDPOINT, "RPC_ENDPOINT_POLYGON is not set"),
  capacity: 100,
  rateLimit: 100,
  retryAttempts: RPC_RETRY_ATTEMPTS,
  retrySchedule: RPC_RETRY_SCHEDULE,
});

export const logger: Logger = createLogger("sqd:polygon");

// A ChainContext for the generated ABI contract wrappers (ContractBase / Multicall),
// backed by the RPC client above. Shape matches @subsquid/evm-abi's `Chain`.
export const chainContext = {
  _chain: {
    client: {
      // A read a node could not serve is asked again; see retryWhenStateUnavailable.
      call: <T = any>(method: string, params?: unknown[]): Promise<T> =>
        rpc.call<T>(method, params as any[], {
          validateError: retryWhenStateUnavailable,
        }),
    },
  },
};

// Types kept API-compatible with the previous evm-processor exports so handlers and
// util files do not need to change. `Block` is the block HEADER (matching the prior
// naming); `Context` is the augmented batch context, including `_chain` for RPC.
export type Block = evmObjects.BlockHeader<Fields>;
export type Log = evmObjects.Log<Fields>;
export type Transaction = evmObjects.Transaction<Fields>;
export type BlockData = evmObjects.Block<Fields>;
export interface Context {
  _chain: typeof chainContext._chain;
  store: Store;
  log: Logger;
  blocks: BlockData[];
  isHead: boolean;
}

const collectionV2Topics = [
  CollectionV2ABI.events.SetGlobalMinter.topic,
  CollectionV2ABI.events.SetGlobalManager.topic,
  CollectionV2ABI.events.SetItemMinter.topic,
  CollectionV2ABI.events.SetItemManager.topic,
  CollectionV2ABI.events.AddItem.topic,
  CollectionV2ABI.events.RescueItem.topic,
  CollectionV2ABI.events.UpdateItemData.topic,
  CollectionV2ABI.events.Issue.topic,
  CollectionV2ABI.events.SetApproved.topic,
  CollectionV2ABI.events.SetEditable.topic,
  CollectionV2ABI.events.Complete.topic,
  CollectionV2ABI.events.CreatorshipTransferred.topic,
  CollectionV2ABI.events.OwnershipTransferred.topic,
  CollectionV2ABI.events.Transfer.topic,
];

export const dataSource = new DataSourceBuilder()
  .setPortal(portalSource(PORTAL_DATASET))
  .setBlockRange(getBlockRange(Network.MATIC))
  .setFields(fields)
  .addLog({
    where: {
      address: [addresses.CollectionFactory, addresses.CollectionFactoryV3],
      topic0: [
        CollectionFactoryABI.events.ProxyCreated.topic,
        CollectionFactoryV3ABI.events.ProxyCreated.topic,
      ],
    },
  })
  .addLog({
    where: {
      address: [addresses.Marketplace, addresses.MarketplaceV2],
      topic0: [
        MarketplaceABI.events.OrderCreated.topic,
        MarketplaceABI.events.OrderSuccessful.topic,
        MarketplaceABI.events.OrderCancelled.topic,
        MarketplaceV2ABI.events.OrderCreated.topic,
        MarketplaceV2ABI.events.OrderSuccessful.topic,
        MarketplaceV2ABI.events.OrderCancelled.topic,
      ],
    },
  })
  .addLog({
    where: {
      address: [addresses.Bid, addresses.BidV2],
      topic0: [
        BidABI.events.BidCreated.topic,
        BidABI.events.BidAccepted.topic,
        BidABI.events.BidCancelled.topic,
      ],
    },
  })
  .addLog({
    where: {
      address: [addresses.OldCommittee, addresses.Committee],
      topic0: [CommitteeABI.events.MemberSet.topic],
    },
  })
  .addLog({
    where: { address: collections.addresses, topic0: collectionV2Topics },
    include: { transaction: true },
    range: {
      from: startBlockByNetwork[parseInt(chainId.toString())].Factory,
      to: collections.height,
    },
  })
  .addLog({
    where: { topic0: collectionV2Topics },
    include: { transaction: true },
    range: { from: collections.height + 1 },
  })
  .addLog({
    where: {
      address: [addresses.Rarity, addresses.RaritiesWithOracle],
      topic0: [
        RaritiesABI.events.AddRarity.topic,
        RaritiesABI.events.UpdatePrice.topic,
        RaritiesWithOracleABI.events.AddRarity.topic,
        RaritiesWithOracleABI.events.UpdatePrice.topic,
      ],
    },
    include: { transaction: true },
  })
  .addLog({
    where: {
      address: [addresses.CollectionManager],
      topic0: [CollectionManagerABI.events.RaritiesSet.topic],
    },
    include: { transaction: true },
  })
  .addLog({
    where: {
      address: [addresses.OffChainMarketplace],
      topic0: [OffChainMarketplace.events.Traded.topic],
    },
    include: { transaction: true },
  })
  .addLog({
    where: {
      address: [addresses.OffChainMarketplaceV2],
      topic0: [OffChainMarketplace.events.Traded.topic],
    },
    include: { transaction: true },
  })
  // V3 declares its own ABI module: its Traded event carries an extra indexed
  // _tradeDigest, so the topic differs from V1/V2 and must come from that module.
  .addLog({
    where: {
      address: [addresses.OffChainMarketplaceV3],
      topic0: [OffChainMarketplaceV3.events.Traded.topic],
    },
    include: { transaction: true },
  })
  // Fee configuration of every deployed marketplace version. handleTraded needs these values on every
  // trade and used to fetch them over RPC each time; ingesting the changes instead keeps the cached
  // copy current for free. Each version keeps its own configuration, and handleTraded resolves it by
  // the emitting contract, so all of them have to be ingested and not just the newest.
  .addLog({
    where: {
      address: offChainMarketplaceAddresses,
      topic0: [
        OffChainMarketplace.events.FeeCollectorUpdated.topic,
        OffChainMarketplace.events.FeeRateUpdated.topic,
        OffChainMarketplace.events.RoyaltiesRateUpdated.topic,
      ],
    },
  })
  // The store's fee and fee owner, which every primary sale records. Without these the cache keeps the
  // value read when the process started, so a reindex stamps a 2021 fee owner on every later mint.
  .addLog({
    where: {
      address: [addresses.CollectionStore],
      topic0: [
        CollectionStoreABI.events.SetFee.topic,
        CollectionStoreABI.events.SetFeeOwner.topic,
      ],
    },
  })
  // MarketplaceV2's and BidV2's fees collector, its cut and the royalties cut, which every order and bid
  // sale records. Without these the cache keeps the values read when the process started, so after a
  // change every sale records the old collector until the next restart. BidV2 emits the same three
  // events with the same signatures, so MarketplaceV2's topics match both.
  .addLog({
    where: {
      address: [addresses.MarketplaceV2, addresses.BidV2],
      topic0: [
        MarketplaceV2ABI.events.FeesCollectorSet.topic,
        MarketplaceV2ABI.events.ChangedFeesCollectorCutPerMillion.topic,
        MarketplaceV2ABI.events.ChangedRoyaltiesCutPerMillion.topic,
      ],
    },
  })
  .addLog({
    where: {
      address: addresses.CreditsManager,
      topic0: [CreditsManagerABI.events.CreditUsed.topic],
    },
    include: { transaction: true },
  })
  .addLog({
    where: {
      address: [addresses.Spoke],
      topic0: [SpokeABI.events.OrderCreated.topic],
    },
    include: { transaction: true },
    range: {
      from: startBlockByNetwork[parseInt(chainId.toString())].Spoke,
    },
  })
  .build();
