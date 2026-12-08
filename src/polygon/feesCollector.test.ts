process.env.POLYGON_CHAIN_ID = "137";

import { Network } from "@dcl/schemas";
import * as MarketplaceV2ABI from "./abi/MarketplaceV2";
import * as ERC721BidV2ABI from "./abi/ERC721BidV2";
import { getAddresses } from "../common/utils/addresses";
import type { Block, BlockData, Context } from "./processor";
import {
  beginFeeBatch,
  endFeeBatch,
  getBidV2ContractData,
  getMarketplaceV2ContractData,
  resetFeesCollectorContractData,
} from "./state";
import { applyFeeUpdate, queueFeeUpdate, QueuedFeeUpdate } from "./utils/feeUpdates";

// The chain reads behind a cold-cache seed. Replaced per test so a fake can answer by block height.
jest.mock("./abi/MarketplaceV2", () => ({
  ...jest.requireActual("./abi/MarketplaceV2"),
  Contract: jest.fn(),
}));
jest.mock("./abi/ERC721BidV2", () => ({
  ...jest.requireActual("./abi/ERC721BidV2"),
  Contract: jest.fn(),
}));
const { Contract: MarketplaceV2Mock } = jest.requireMock("./abi/MarketplaceV2") as {
  Contract: jest.Mock;
};
const { Contract: BidV2Mock } = jest.requireMock("./abi/ERC721BidV2") as {
  Contract: jest.Mock;
};

/**
 * Every order and bid sale records the fees collector in force at its own log position, whatever the
 * batch boundaries and wherever the process started. These pin that a FeesCollectorSet changes the
 * collector of the sales after it without a restart, that each contract keeps its own, that a cold
 * seed reads the state BEFORE the sale's block, and that a failed batch's update never reaches its
 * retry.
 */
const { MarketplaceV2, BidV2 } = getAddresses(Network.MATIC);
const COMMITTEE_MULTISIG = "0xb08e3e7cc815213304d884c88ca476ebc50eaab2";
const FEE_COLLECTOR_SAFE = "0x184e4d9a26add0af1eafc145550e890a421f16d7";
// The block where MarketplaceV2's collector changed: state at N is post-block, so it holds the new one.
const N = 94_266_475;
const { FeesCollectorSet, ChangedFeesCollectorCutPerMillion } = MarketplaceV2ABI.events;

const ctx = {} as unknown as Context;
const blockAt = (height: number) => ({ height } as unknown as Block);
const pad = (hex: string) => "0x" + hex.replace(/^0x/, "").padStart(64, "0");
const word = (n: bigint) => n.toString(16).padStart(64, "0");

const queued = (address: string, topics: string[], data: string, height: number) => {
  const log = {
    address,
    logIndex: 9,
    transactionHash: "0x" + "ab".repeat(32),
    topics,
    data,
  } as unknown as QueuedFeeUpdate["log"];
  const update = queueFeeUpdate(topics[0], log, { header: blockAt(height) } as unknown as BlockData)!;
  return () => applyFeeUpdate(update.topic, update.log, update.event);
};

// Both collectors are indexed, so they travel in the topics and the data is empty.
const collectorChange = (address: string, height = N) =>
  queued(
    address,
    [FeesCollectorSet.topic, pad(COMMITTEE_MULTISIG), pad(FEE_COLLECTOR_SAFE)],
    "0x",
    height
  );

const cutChange = (address: string, cut: bigint, height = N) =>
  queued(address, [ChangedFeesCollectorCutPerMillion.topic], "0x" + word(cut), height);

// The chain as it was for both contracts: the committee multisig up to block N, the safe from N on.
const chain = (mock: jest.Mock) =>
  mock.mockImplementation((_ctx: Context, block: Block) => ({
    feesCollectorCutPerMillion: async () => BigInt(25000),
    feesCollector: async () => (block.height >= N ? FEE_COLLECTOR_SAFE : COMMITTEE_MULTISIG),
    royaltiesCutPerMillion: async () => BigInt(25000),
  }));

// A chain that never changed, so only an ingested update can move the collector.
const frozenChain = (mock: jest.Mock) =>
  mock.mockImplementation(() => ({
    feesCollectorCutPerMillion: async () => BigInt(25000),
    feesCollector: async () => COMMITTEE_MULTISIG,
    royaltiesCutPerMillion: async () => BigInt(25000),
  }));

const orderCollectorAt = async (height: number) =>
  (await getMarketplaceV2ContractData(ctx, blockAt(height))).feesCollector?.toLowerCase();

const bidCollectorAt = async (height: number) =>
  (await getBidV2ContractData(ctx, blockAt(height))).feesCollector?.toLowerCase();

describe("getMarketplaceV2ContractData and getBidV2ContractData", () => {
  beforeEach(() => {
    resetFeesCollectorContractData();
    MarketplaceV2Mock.mockReset();
    BidV2Mock.mockReset();
    // The seed logs an INFO line; keep the test output to the assertions.
    jest.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("when the process started long before the collector changes mid-stream", () => {
    let collectors: (string | undefined)[];

    beforeEach(async () => {
      frozenChain(MarketplaceV2Mock);
      beginFeeBatch(N - 1_000_000);
      const before = await orderCollectorAt(N - 1_000_000);
      endFeeBatch(N - 1);
      beginFeeBatch(N);
      collectorChange(MarketplaceV2)();
      const after = await orderCollectorAt(N + 10);
      endFeeBatch(N + 10);
      beginFeeBatch(N + 11);
      const later = await orderCollectorAt(N + 1_000_000);
      endFeeBatch(N + 1_000_000);
      collectors = [before, after, later];
    });

    it("should give every sale after the change the new collector", () => {
      expect(collectors).toEqual([COMMITTEE_MULTISIG, FEE_COLLECTOR_SAFE, FEE_COLLECTOR_SAFE]);
    });

    it("should read the chain only once, for the cold seed", () => {
      expect(MarketplaceV2Mock).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the process starts cold at a block holding a sale, the change and another sale, in that order", () => {
    let collectors: (string | undefined)[];

    beforeEach(async () => {
      chain(MarketplaceV2Mock);
      beginFeeBatch(N);
      const before = await orderCollectorAt(N);
      collectorChange(MarketplaceV2)();
      const after = await orderCollectorAt(N);
      endFeeBatch(N);
      collectors = [before, after];
    });

    it("should give the first sale the collector before the change and the second the new one", () => {
      expect(collectors).toEqual([COMMITTEE_MULTISIG, FEE_COLLECTOR_SAFE]);
    });

    it("should seed from the block before the sale's", () => {
      expect(MarketplaceV2Mock.mock.calls[0][1].height).toBe(N - 1);
    });
  });

  describe("when the process starts cold after the change", () => {
    let collector: string | undefined;

    beforeEach(async () => {
      chain(MarketplaceV2Mock);
      beginFeeBatch(N + 100);
      collector = await orderCollectorAt(N + 100);
      endFeeBatch(N + 100);
    });

    it("should give the sale the collector in force at its block", () => {
      expect(collector).toBe(FEE_COLLECTOR_SAFE);
    });
  });

  describe("when MarketplaceV2 changes its collector and BidV2 has not yet", () => {
    let collectors: (string | undefined)[];

    beforeEach(async () => {
      frozenChain(MarketplaceV2Mock);
      frozenChain(BidV2Mock);
      beginFeeBatch(N);
      await orderCollectorAt(N);
      await bidCollectorAt(N);
      collectorChange(MarketplaceV2)();
      collectors = [await orderCollectorAt(N + 1), await bidCollectorAt(N + 1)];
      endFeeBatch(N + 1);
    });

    it("should change only MarketplaceV2's sales", () => {
      expect(collectors).toEqual([FEE_COLLECTOR_SAFE, COMMITTEE_MULTISIG]);
    });
  });

  describe("when BidV2 changes its collector", () => {
    let collector: string | undefined;

    beforeEach(async () => {
      frozenChain(BidV2Mock);
      beginFeeBatch(N);
      await bidCollectorAt(N);
      collectorChange(BidV2, N + 14)();
      collector = await bidCollectorAt(N + 14);
      endFeeBatch(N + 14);
    });

    it("should give the bid sales after it the new collector", () => {
      expect(collector).toBe(FEE_COLLECTOR_SAFE);
    });
  });

  describe("when MarketplaceV2 changes its fees collector cut", () => {
    let cut: bigint | undefined;

    beforeEach(async () => {
      frozenChain(MarketplaceV2Mock);
      beginFeeBatch(N);
      await orderCollectorAt(N);
      cutChange(MarketplaceV2, BigInt(15000))();
      cut = (await getMarketplaceV2ContractData(ctx, blockAt(N + 1))).feesCollectorCutPerMillion;
      endFeeBatch(N + 1);
    });

    it("should give the sales after it the new cut", () => {
      expect(cut).toBe(BigInt(15000));
    });
  });

  describe("when a batch applies the change and fails before committing", () => {
    let retry: string | undefined;

    beforeEach(async () => {
      chain(MarketplaceV2Mock);
      beginFeeBatch(N);
      await orderCollectorAt(N);
      collectorChange(MarketplaceV2)();
      // The batch throws: the processor hands the same range back without ending it.
      beginFeeBatch(N);
      retry = await orderCollectorAt(N);
    });

    it("should give the retry's first sale the collector before the change", () => {
      expect(retry).toBe(COMMITTEE_MULTISIG);
    });
  });

  describe("when the sale is before MarketplaceV2's start block", () => {
    let data: Awaited<ReturnType<typeof getMarketplaceV2ContractData>>;

    beforeEach(async () => {
      chain(MarketplaceV2Mock);
      data = await getMarketplaceV2ContractData(ctx, blockAt(1));
    });

    it("should not read the chain, since there is no contract to read", () => {
      expect(MarketplaceV2Mock).not.toHaveBeenCalled();
    });

    it("should leave the configuration empty", () => {
      expect([data.feesCollector, data.feesCollectorCutPerMillion, data.royaltiesCutPerMillion]).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
    });
  });

  describe("when the sale is in BidV2's start block, the one it was deployed in", () => {
    const BIDV2_START = 22_913_743;

    beforeEach(async () => {
      chain(BidV2Mock);
      await getBidV2ContractData(ctx, blockAt(BIDV2_START));
    });

    // There is no BidV2 before that block, so the block before the sale's has nothing to read.
    it("should read that block rather than the one before it", () => {
      expect(BidV2Mock.mock.calls[0][1].height).toBe(BIDV2_START);
    });
  });

  describe("when the chain read fails", () => {
    let seed: Promise<unknown>;

    beforeEach(() => {
      MarketplaceV2Mock.mockImplementation(() => ({
        feesCollectorCutPerMillion: async () => BigInt(25000),
        feesCollector: async () => {
          throw new Error("RPC unavailable");
        },
        royaltiesCutPerMillion: async () => BigInt(25000),
      }));
      seed = getMarketplaceV2ContractData(ctx, blockAt(N));
    });

    // Carrying on would skip the sale for good: the next batch never replays it.
    it("should reject so the batch fails and is retried", async () => {
      await expect(seed).rejects.toThrow("RPC unavailable");
    });

    it("should not keep the values it did read", async () => {
      await seed.catch(() => undefined);
      MarketplaceV2Mock.mockReset();
      chain(MarketplaceV2Mock);
      await getMarketplaceV2ContractData(ctx, blockAt(N));
      expect(MarketplaceV2Mock).toHaveBeenCalledTimes(1);
    });
  });
});

// The subscription and the decoding use MarketplaceV2's events for BidV2's logs too. Pinned so an ABI
// that drifts breaks a test instead of leaving BidV2's updates unmatched, which fails silently.
describe("BidV2's fee update topics", () => {
  let topics: { marketplace: string[]; bid: string[] };

  beforeEach(() => {
    topics = {
      marketplace: [
        MarketplaceV2ABI.events.FeesCollectorSet.topic,
        MarketplaceV2ABI.events.ChangedFeesCollectorCutPerMillion.topic,
        MarketplaceV2ABI.events.ChangedRoyaltiesCutPerMillion.topic,
      ],
      bid: [
        ERC721BidV2ABI.events.FeesCollectorSet.topic,
        ERC721BidV2ABI.events.ChangedFeesCollectorCutPerMillion.topic,
        ERC721BidV2ABI.events.ChangedRoyaltiesCutPerMillion.topic,
      ],
    };
  });

  it("should be MarketplaceV2's, so MarketplaceV2's events match and decode both", () => {
    expect(topics.bid).toEqual(topics.marketplace);
  });
});

// The same logs decoded with both ABIs: equal topics alone would not catch a parameter that moved
// between the topics and the data.
describe("a BidV2 fee update decoded with MarketplaceV2's ABI", () => {
  let decoded: { marketplace: unknown[]; bid: unknown[] };

  beforeEach(() => {
    const collectorLog = {
      topics: [FeesCollectorSet.topic, pad(COMMITTEE_MULTISIG), pad(FEE_COLLECTOR_SAFE)],
      data: "0x",
    };
    const cutLog = { topics: [ChangedFeesCollectorCutPerMillion.topic], data: "0x" + word(BigInt(15000)) };
    const royaltiesLog = {
      topics: [MarketplaceV2ABI.events.ChangedRoyaltiesCutPerMillion.topic],
      data: "0x" + word(BigInt(12500)),
    };
    decoded = {
      marketplace: [
        FeesCollectorSet.decode(collectorLog).newFeesCollector,
        ChangedFeesCollectorCutPerMillion.decode(cutLog).feesCollectorCutPerMillion,
        MarketplaceV2ABI.events.ChangedRoyaltiesCutPerMillion.decode(royaltiesLog).royaltiesCutPerMillion,
      ],
      bid: [
        ERC721BidV2ABI.events.FeesCollectorSet.decode(collectorLog)._newFeesCollector,
        ERC721BidV2ABI.events.ChangedFeesCollectorCutPerMillion.decode(cutLog)._feesCollectorCutPerMillion,
        ERC721BidV2ABI.events.ChangedRoyaltiesCutPerMillion.decode(royaltiesLog)._royaltiesCutPerMillion,
      ],
    };
  });

  it("should read the same values as BidV2's own ABI", () => {
    expect(decoded.marketplace).toEqual(decoded.bid);
  });
});
