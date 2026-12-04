import type { BlockData, Context } from "./processor";
import { getSaleFees } from "./state";

jest.mock("../abi/Marketplace", () => ({
  ...jest.requireActual("../abi/Marketplace"),
  Contract: jest.fn(),
}));
jest.mock("../abi/ERC721Bid", () => ({
  ...jest.requireActual("../abi/ERC721Bid"),
  Contract: jest.fn(),
}));
const { Contract: MarketplaceMock } = jest.requireMock("../abi/Marketplace") as {
  Contract: jest.Mock;
};
const { Contract: BidMock } = jest.requireMock("../abi/ERC721Bid") as {
  Contract: jest.Mock;
};

const ctx = {} as unknown as Context;
const OWNER_A = "0x000000000000000000000000000000000000000a";
const blockAt = (height: number, hash: string) =>
  ({ header: { height, hash } } as unknown as BlockData);

describe("getSaleFees", () => {
  let ownerCutPerMillion: jest.Mock;
  let owner: jest.Mock;

  beforeEach(() => {
    ownerCutPerMillion = jest.fn().mockResolvedValue(BigInt(25_000));
    owner = jest.fn().mockResolvedValue(OWNER_A);
    MarketplaceMock.mockImplementation(() => ({ ownerCutPerMillion, owner }));
    BidMock.mockImplementation(() => ({ ownerCutPerMillion, owner }));
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  describe("when two sales of the same block ask for the Marketplace's fees", () => {
    beforeEach(async () => {
      await getSaleFees(ctx, blockAt(100, "0xaa"), "Marketplace");
      await getSaleFees(ctx, blockAt(100, "0xaa"), "Marketplace");
    });

    it("should read the contract once, at that block", () => {
      expect(MarketplaceMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the same height comes back with another hash, after a reorg", () => {
    beforeEach(async () => {
      await getSaleFees(ctx, blockAt(101, "0xbb"), "Marketplace");
      await getSaleFees(ctx, blockAt(101, "0xcc"), "Marketplace");
    });

    it("should read the contract again for the new block", () => {
      expect(MarketplaceMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("when a bid's fees are asked for", () => {
    let fees: { ownerCutPerMillion: bigint; owner: string };

    beforeEach(async () => {
      fees = await getSaleFees(ctx, blockAt(102, "0xdd"), "ERC721Bid");
    });

    it("should read them from the bid contract", () => {
      expect({ bid: BidMock.mock.calls.length, marketplace: MarketplaceMock.mock.calls.length, fees }).toEqual({
        bid: 1,
        marketplace: 0,
        fees: { ownerCutPerMillion: BigInt(25_000), owner: OWNER_A },
      });
    });
  });

  describe("when the Marketplace's cut cannot be read", () => {
    let fees: { ownerCutPerMillion: bigint; owner: string };

    beforeEach(async () => {
      ownerCutPerMillion.mockRejectedValueOnce(new Error("execution reverted"));
      fees = await getSaleFees(ctx, blockAt(103, "0xee"), "Marketplace");
    });

    it("should take it as no cut, as the marketplace subgraph does", () => {
      expect(fees.ownerCutPerMillion).toBe(BigInt(0));
    });
  });
});
