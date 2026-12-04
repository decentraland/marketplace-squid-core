import {
  Item,
  ItemType,
  Metadata,
  NFT,
  Wearable,
  WearableCategory,
} from "../../../../model";
import { setItemWearableSearchFields, setNFTWearableSearchFields } from ".";

const ITEM_ID = "0x0000000000000000000000000000000000000c01-0";

describe("when a wearable's search fields are set", () => {
  let wearable: Wearable;
  let metadatas: Map<string, Metadata>;

  beforeEach(() => {
    wearable = new Wearable({
      id: ITEM_ID,
      name: "VALDÉ Armor",
      description: "Made in INNOVACIÓN",
      category: WearableCategory.upper_body,
      bodyShapes: [],
    });
    metadatas = new Map([
      [
        ITEM_ID,
        new Metadata({ id: ITEM_ID, itemType: ItemType.wearable_v2, wearable }),
      ],
    ]);
  });

  describe("and they belong to an NFT", () => {
    let nft: NFT;

    beforeEach(() => {
      nft = new NFT({
        id: `${ITEM_ID}-1`,
        itemType: ItemType.wearable_v2,
        metadata: metadatas.get(ITEM_ID),
      });
      setNFTWearableSearchFields(nft, metadatas);
    });

    it("should lowercase the name and description the way the subgraph does", () => {
      expect(nft.searchText).toBe("valdÉ armor made in innovaciÓn");
    });
  });

  describe("and they belong to an item", () => {
    let item: Item;

    beforeEach(() => {
      item = new Item({
        id: ITEM_ID,
        itemType: ItemType.wearable_v2,
        metadata: metadatas.get(ITEM_ID),
      });
      setItemWearableSearchFields(
        item,
        metadatas,
        new Map([[ITEM_ID, wearable]])
      );
    });

    it("should lowercase the name and description the way the subgraph does", () => {
      expect(item.searchText).toBe("valdÉ armor made in innovaciÓn");
    });
  });
});
