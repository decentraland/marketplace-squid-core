import { Network } from "@dcl/schemas";
import { getAddresses } from "../../common/utils/addresses";
import { getNFTId } from "../../common/utils/nft";
import { Category, NFT, Parcel } from "../../model";
import type { BlockData } from "../processor";
import { handleUpdate } from "./parcel";

describe("when a parcel's data is updated", () => {
  let nft: NFT;
  let data: string;

  const update = () =>
    handleUpdate(
      { assetId: BigInt(42), data } as never,
      { header: { height: 1, timestamp: 1_600_000_000_000 } } as unknown as BlockData,
      new Map([[nft.id, new Parcel({ id: nft.id, x: BigInt(7), y: BigInt(143) })]]),
      new Map([[nft.id, nft]]),
      new Map([[BigInt(42), { _0: BigInt(7), _1: BigInt(143) }]]),
      new Map()
    );

  beforeEach(() => {
    const id = getNFTId(
      getAddresses(Network.ETHEREUM).LANDRegistry,
      "42",
      Category.parcel
    );
    nft = new NFT({ id, name: "Writer's Room", searchText: "7,143,writer's room" });
  });

  describe("and it gives the parcel a name", () => {
    beforeEach(() => {
      data = '0,"Écrivains Room",""';
      update();
    });

    it("should search by its coordinates and its name, lowercased as the subgraph does", () => {
      expect(nft.searchText).toBe("7,143,Écrivains room");
    });
  });

  describe("and it takes the parcel's name away", () => {
    beforeEach(() => {
      data = '0,"",""';
      update();
    });

    it("should search by its coordinates alone, not by the old name", () => {
      expect(nft.searchText).toBe("7,143");
    });
  });
});
