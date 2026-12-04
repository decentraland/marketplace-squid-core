import { Network } from "@dcl/schemas";
import { getAddresses } from "../common/utils/addresses";
import type { BlockData, Context } from "./processor";
import { getSaleFees } from "./state";

const OWNER_A = "0x000000000000000000000000000000000000000a";
const OWNER_B = "0x000000000000000000000000000000000000000b";
const word = (hex: string) => "0x" + hex.replace(/^0x/, "").padStart(64, "0");
const OWNER_SELECTOR = "0x8da5cb5b";
const CUT_SELECTOR = "0xa01f79d4";

class RpcError extends Error {
  constructor(message: string, public code: number) {
    super(message);
  }
  get name() {
    return "RpcError";
  }
}

const blockAt = (height: number, hash: string) =>
  ({ header: { height, hash } } as unknown as BlockData);

/**
 * A node that answers each block hash from its own state, as a node does with an EIP-1898 selector.
 * A call by height alone would not find its state here.
 */
const nodeWith = (stateByHash: Record<string, { cut: number; owner: string }>) =>
  jest.fn(async (_method: string, [call, selector]: [{ data: string }, { blockHash?: string }]) => {
    const state = selector?.blockHash ? stateByHash[selector.blockHash] : undefined;
    if (!state) throw new Error(`unknown block ${JSON.stringify(selector)}`);
    return call.data === CUT_SELECTOR ? word(state.cut.toString(16)) : word(state.owner);
  });

describe("getSaleFees", () => {
  let call: jest.Mock;
  let ctx: Context;

  afterEach(() => {
    jest.resetAllMocks();
  });

  describe("when a block's Marketplace fees are read", () => {
    beforeEach(async () => {
      call = nodeWith({ "0xa1": { cut: 25_000, owner: OWNER_A } });
      ctx = { _chain: { client: { call } } } as unknown as Context;
      await getSaleFees(ctx, blockAt(100, "0xa1"), "Marketplace");
      await getSaleFees(ctx, blockAt(100, "0xa1"), "Marketplace");
    });

    it("should read both values once, at that block's hash, from the Marketplace", () => {
      expect(call.mock.calls.map(([, [c, selector]]) => [c.to, c.data, selector])).toEqual([
        [getAddresses(Network.ETHEREUM).Marketplace, CUT_SELECTOR, { blockHash: "0xa1", requireCanonical: true }],
        [getAddresses(Network.ETHEREUM).Marketplace, OWNER_SELECTOR, { blockHash: "0xa1", requireCanonical: true }],
      ]);
    });
  });

  describe("when the log's branch and another one hold different owners at the same height", () => {
    let fees: { ownerCutPerMillion: bigint; owner: string }[];

    beforeEach(async () => {
      call = nodeWith({
        "0xa2": { cut: 25_000, owner: OWNER_A },
        "0xb2": { cut: 10_000, owner: OWNER_B },
      });
      ctx = { _chain: { client: { call } } } as unknown as Context;
      fees = [
        await getSaleFees(ctx, blockAt(101, "0xa2"), "ERC721Bid"),
        await getSaleFees(ctx, blockAt(101, "0xb2"), "ERC721Bid"),
      ];
    });

    it("should give each branch its own state, read from the bid contract", () => {
      expect({ to: call.mock.calls[0][1][0].to, fees }).toEqual({
        to: getAddresses(Network.ETHEREUM).ERC721Bid,
        fees: [
          { ownerCutPerMillion: BigInt(25_000), owner: OWNER_A },
          { ownerCutPerMillion: BigInt(10_000), owner: OWNER_B },
        ],
      });
    });
  });

  describe("when the Marketplace reverts on its cut", () => {
    let fees: { ownerCutPerMillion: bigint; owner: string };

    beforeEach(async () => {
      call = jest.fn(async (_method: string, [c]: [{ data: string }]) => {
        if (c.data === CUT_SELECTOR) throw new RpcError("execution reverted", 3);
        return word(OWNER_A);
      });
      ctx = { _chain: { client: { call } } } as unknown as Context;
      fees = await getSaleFees(ctx, blockAt(102, "0xa3"), "Marketplace");
    });

    it("should take it as no cut, as the marketplace subgraph does", () => {
      expect(fees.ownerCutPerMillion).toBe(BigInt(0));
    });
  });

  describe("when a node answers a revert under a generic code", () => {
    let fees: { ownerCutPerMillion: bigint; owner: string };

    beforeEach(async () => {
      call = jest.fn(async (_method: string, [c]: [{ data: string }]) => {
        if (c.data === CUT_SELECTOR) throw new RpcError("execution reverted", -32000);
        return word(OWNER_A);
      });
      ctx = { _chain: { client: { call } } } as unknown as Context;
      fees = await getSaleFees(ctx, blockAt(105, "0xa6"), "Marketplace");
    });

    it("should also take it as no cut", () => {
      expect(fees.ownerCutPerMillion).toBe(BigInt(0));
    });
  });

  describe("when the node says the block itself was reverted and then recovers", () => {
    let failure: unknown;
    let fees: { ownerCutPerMillion: bigint; owner: string };

    beforeEach(async () => {
      let failed = false;
      call = jest.fn(async (_method: string, [c]: [{ data: string }]) => {
        if (c.data === CUT_SELECTOR && !failed) {
          failed = true;
          throw new RpcError("requested block was reverted and is no longer canonical", -32001);
        }
        return c.data === CUT_SELECTOR ? word((25_000).toString(16)) : word(OWNER_A);
      });
      ctx = { _chain: { client: { call } } } as unknown as Context;
      failure = await getSaleFees(ctx, blockAt(106, "0xa7"), "Marketplace").catch((error) => error);
      fees = await getSaleFees(ctx, blockAt(106, "0xa7"), "Marketplace");
    });

    it("should fail the read instead of taking it as no cut", () => {
      expect((failure as Error).message).toBe("requested block was reverted and is no longer canonical");
    });

    it("should read the real cut on the next try", () => {
      expect(fees.ownerCutPerMillion).toBe(BigInt(25_000));
    });
  });

  describe("when the node fails to read the cut and then recovers", () => {
    let failure: unknown;
    let fees: { ownerCutPerMillion: bigint; owner: string };

    beforeEach(async () => {
      let failed = false;
      call = jest.fn(async (_method: string, [c]: [{ data: string }]) => {
        if (c.data === CUT_SELECTOR && !failed) {
          failed = true;
          throw new RpcError("missing trie node", -32000);
        }
        return c.data === CUT_SELECTOR ? word((25_000).toString(16)) : word(OWNER_A);
      });
      ctx = { _chain: { client: { call } } } as unknown as Context;
      failure = await getSaleFees(ctx, blockAt(103, "0xa4"), "Marketplace").catch((error) => error);
      fees = await getSaleFees(ctx, blockAt(103, "0xa4"), "Marketplace");
    });

    it("should fail the read instead of taking it as no cut", () => {
      expect((failure as Error).message).toBe("missing trie node");
    });

    it("should read the real cut on the next try", () => {
      expect(fees.ownerCutPerMillion).toBe(BigInt(25_000));
    });
  });

  describe("when the bid contract reverts on its cut", () => {
    let failure: unknown;

    beforeEach(async () => {
      call = jest.fn(async (_method: string, [c]: [{ data: string }]) => {
        if (c.data === CUT_SELECTOR) throw new RpcError("execution reverted", 3);
        return word(OWNER_A);
      });
      ctx = { _chain: { client: { call } } } as unknown as Context;
      failure = await getSaleFees(ctx, blockAt(104, "0xa5"), "ERC721Bid").catch((error) => error);
    });

    it("should fail the read, as the collections subgraph's call does", () => {
      expect((failure as Error).message).toBe("execution reverted");
    });
  });
});
