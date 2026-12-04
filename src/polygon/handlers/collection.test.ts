import { createAccount } from "../../common/modules/account";
import {
  Account,
  Collection,
  Curation,
  Item,
  Network as ModelNetwork,
  Rarity,
  Currency,
} from "../../model";
import { getBlockWhereRescueItemsStarted } from "../modules/curation";
import type { Block, Context, Log, Transaction } from "../processor";
import type { PolygonInMemoryState, PolygonStoredData } from "../types";
import {
  getCurator,
  handleAddItem,
  handleRescueItem,
  handleSetApproved,
} from "./collection";

const MEMBER = "0x2a39d4f68133491f0442496f601cde2a945b6d31";
const RELAYER = "0x0000000000000000000000000000000000000b0b";
const COLLECTION = "0x0000000000000000000000000000000000000c01";
const TX_HASH = `0x${"ab".repeat(32)}`;
const word = (hex: string) => hex.padStart(64, "0");
// executeMetaTransaction(member, data, r, s, v): the member is its first word.
const metaTransaction = `0c53c51c${word(MEMBER.slice(2))}${word("a0")}`;

type CollectionTransaction = Transaction & { input: string };
type CollectionLog = Log & { transactionHash: string };

describe("getCurator", () => {
  let transaction: { input: string; from: string };

  describe("when the committee member sends manageCollection", () => {
    beforeEach(() => {
      transaction = { input: `0x81c9308e${word("1")}`, from: MEMBER };
    });

    it("should be the sender", () => {
      expect(getCurator(transaction)).toBe(MEMBER);
    });
  });

  describe("when a relayer forwards the member's meta transaction", () => {
    beforeEach(() => {
      transaction = {
        input: `0x07bd3522${word("2")}${word("3")}${metaTransaction}`,
        from: RELAYER,
      };
    });

    it("should be the meta transaction's signer, not the relayer", () => {
      expect(getCurator(transaction)).toBe(MEMBER);
    });
  });

  describe("when a relayer sends the member's meta transaction directly", () => {
    beforeEach(() => {
      transaction = { input: `0x${metaTransaction}`, from: RELAYER };
    });

    it("should be the meta transaction's signer, not the relayer", () => {
      expect(getCurator(transaction)).toBe(MEMBER);
    });
  });

  describe("when a relayer sends the member's meta transaction through sponsoredCallV2", () => {
    beforeEach(() => {
      transaction = {
        input: `0xad718d2a${word("2")}${word("a0")}${metaTransaction}`,
        from: RELAYER,
      };
    });

    it("should be the meta transaction's signer, not the relayer", () => {
      expect(getCurator(transaction)).toBe(MEMBER);
    });
  });

  describe("when the transaction is anything else", () => {
    beforeEach(() => {
      transaction = { input: "0xa9059cbb", from: MEMBER };
    });

    it("should be undefined", () => {
      expect(getCurator(transaction)).toBeUndefined();
    });
  });
});

describe("handleSetApproved", () => {
  let collection: Collection;
  let item: Item;
  let accounts: Map<string, Account>;
  let curations: Map<string, Curation>;
  let height: number;

  beforeEach(() => {
    collection = new Collection({
      id: COLLECTION,
      isApproved: false,
      itemsCount: 1,
    });
    item = new Item({
      id: `${COLLECTION}-0`,
      searchIsCollectionApproved: false,
    });
    accounts = new Map([
      [`${MEMBER}-POLYGON`, createAccount(MEMBER, ModelNetwork.POLYGON)],
    ]);
    curations = new Map();
  });

  const approve = () =>
    handleSetApproved(
      COLLECTION,
      { _oldValue: false, _newValue: true } as never,
      { height, timestamp: 1_600_000_000_000 } as unknown as Block,
      { logIndex: 7 } as unknown as CollectionLog,
      {
        hash: TX_HASH,
        input: `0x${metaTransaction}`,
        from: RELAYER,
      } as CollectionTransaction,
      {
        collections: new Map([[COLLECTION, collection]]),
        items: new Map([[item.id, item]]),
        accounts,
      } as unknown as PolygonStoredData,
      { curations } as unknown as PolygonInMemoryState
    );

  describe("when the committee approves a collection before rescues existed", () => {
    beforeEach(() => {
      height = Number(getBlockWhereRescueItemsStarted()) - 1;
      approve();
    });

    it("should record the approval as the member's curation of the collection", () => {
      expect(curations.get(`${COLLECTION}-${TX_HASH}-7`)).toEqual(
        expect.objectContaining({
          isApproved: true,
          collection,
          curator: accounts.get(`${MEMBER}-POLYGON`),
        })
      );
    });

    it("should count the curation in the member's account", () => {
      expect(accounts.get(`${MEMBER}-POLYGON`)?.totalCurations).toBe(1);
    });

    it("should mark the collection's items as approved", () => {
      expect(item.searchIsCollectionApproved).toBe(true);
    });
  });

  describe("when the committee approves a collection once rescues exist", () => {
    beforeEach(() => {
      height = Number(getBlockWhereRescueItemsStarted());
      approve();
    });

    it("should record no curation, as each rescued item is one", () => {
      expect(curations.size).toBe(0);
    });

    it("should not count a curation in the member's account", () => {
      expect(accounts.get(`${MEMBER}-POLYGON`)?.totalCurations).toBe(0);
    });
  });
});

describe("handleRescueItem", () => {
  let collection: Collection;
  let item: Item;
  let accounts: Map<string, Account>;
  let curations: Map<string, Curation>;
  let rescueBlock: number;
  let height: number;
  let contentHash: string;

  beforeEach(() => {
    collection = new Collection({ id: COLLECTION });
    item = new Item({
      id: `${COLLECTION}-0`,
      collection,
      contentHash: "QmOld",
      rawMetadata: "1:w:Hat:A hat:hat:BaseMale",
    });
    accounts = new Map();
    curations = new Map();
    rescueBlock = Number(getBlockWhereRescueItemsStarted());
  });

  const rescue = () =>
    handleRescueItem(
      {
        _itemId: BigInt(0),
        _contentHash: contentHash,
        _metadata: "1:w:Hat:A hat:hat:BaseMale",
      } as never,
      { height, timestamp: 1_700_000_000_000 } as unknown as Block,
      { logIndex: 3, address: COLLECTION } as unknown as CollectionLog,
      {
        hash: TX_HASH,
        input: `0x${metaTransaction}`,
        from: RELAYER,
      } as CollectionTransaction,
      {
        collections: new Map([[COLLECTION, collection]]),
        items: new Map([[item.id, item]]),
        accounts,
        metadatas: new Map(),
        wearables: new Map(),
        emotes: new Map(),
      } as unknown as PolygonStoredData,
      { curations } as unknown as PolygonInMemoryState
    );

  describe("when the committee rescues an item with new content", () => {
    beforeEach(() => {
      height = rescueBlock + 1;
      contentHash = "QmNew";
      rescue();
    });

    it("should record the rescue as the member's curation of the item", () => {
      expect(curations.get(`${COLLECTION}-${TX_HASH}-3`)?.curator.id).toBe(
        `${MEMBER}-POLYGON`
      );
    });

    it("should count the curation in the member's account", () => {
      expect(accounts.get(`${MEMBER}-POLYGON`)?.totalCurations).toBe(1);
    });
  });

  describe("when the committee rescues an item with the same content", () => {
    beforeEach(() => {
      height = rescueBlock + 1;
      contentHash = "QmOld";
      rescue();
    });

    it("should record no curation", () => {
      expect(curations.size).toBe(0);
    });
  });

  describe("when the committee rescues an item in the block where rescues started", () => {
    beforeEach(() => {
      height = rescueBlock;
      contentHash = "QmOld";
      rescue();
    });

    it("should record the rescue as a curation even with the same content", () => {
      expect(curations.size).toBe(1);
    });
  });

  describe("when the rescue's content hash is empty", () => {
    beforeEach(() => {
      height = rescueBlock + 1;
      contentHash = "";
      rescue();
    });

    it("should store the hash as null, as the subgraph does", () => {
      expect(item.contentHash).toBeNull();
    });
  });
});

describe("handleAddItem", () => {
  let collection: Collection;
  let items: Map<string, Item>;
  let contentHash: string;

  beforeEach(() => {
    items = new Map();
  });

  const add = () =>
    handleAddItem(
      {} as Context,
      { height: 1, timestamp: 1_700_000_000_000 } as unknown as Block,
      COLLECTION,
      {
        _itemId: BigInt(0),
        _item: {
          rarity: "common",
          maxSupply: BigInt(100),
          totalSupply: BigInt(0),
          price: BigInt(0),
          beneficiary: RELAYER,
          metadata: "1:w:Hat:A hat:hat:BaseMale",
          contentHash,
        },
      } as never,
      {
        collections: new Map([[COLLECTION, collection]]),
        metadatas: new Map(),
        wearables: new Map(),
        emotes: new Map(),
        analytics: new Map(),
        counts: new Map(),
        items,
      } as unknown as PolygonStoredData,
      new Map([
        [
          "common",
          new Rarity({ id: "common", name: "common", price: BigInt(0), currency: Currency.MANA }),
        ],
      ])
    );

  describe("when an item is added to a collection the committee has not approved", () => {
    beforeEach(async () => {
      collection = new Collection({
        id: COLLECTION,
        isApproved: false,
        itemsCount: 0,
        baseURI: "https://example.com/",
        chainId: BigInt(137),
      });
      contentHash = "QmHash";
      await add();
    });

    it("should mark the item's collection as not approved, not leave it empty", () => {
      expect(items.get(`${COLLECTION}-0`)?.searchIsCollectionApproved).toBe(false);
    });
  });

  describe("when an item is added without a content hash", () => {
    beforeEach(async () => {
      collection = new Collection({
        id: COLLECTION,
        isApproved: false,
        itemsCount: 0,
        baseURI: "https://example.com/",
        chainId: BigInt(137),
      });
      contentHash = "";
      await add();
    });

    it("should store the hash as null, as the subgraph does", () => {
      expect(items.get(`${COLLECTION}-0`)?.contentHash).toBeNull();
    });
  });
});

describe("handleRescueItem without the item's row", () => {
  let collection: Collection;
  let curations: Map<string, Curation>;
  let height: number;

  beforeEach(() => {
    collection = new Collection({ id: COLLECTION });
    curations = new Map();
  });

  const rescue = () =>
    handleRescueItem(
      { _itemId: BigInt(0), _contentHash: "QmNew", _metadata: "" } as never,
      { height, timestamp: 1_700_000_000_000 } as unknown as Block,
      { logIndex: 3, address: COLLECTION } as unknown as CollectionLog,
      {
        hash: TX_HASH,
        input: `0x81c9308e${word("1")}`,
        from: MEMBER,
      } as CollectionTransaction,
      {
        collections: new Map([[COLLECTION, collection]]),
        items: new Map(),
        accounts: new Map(),
        metadatas: new Map(),
        wearables: new Map(),
        emotes: new Map(),
      } as unknown as PolygonStoredData,
      { curations } as unknown as PolygonInMemoryState
    );

  describe("when the rescue is in the block where rescues started", () => {
    beforeEach(() => {
      height = Number(getBlockWhereRescueItemsStarted());
      rescue();
    });

    it("should still record the curation, as the subgraph does", () => {
      expect(curations.size).toBe(1);
    });
  });

  describe("when the rescue is in a later block", () => {
    beforeEach(() => {
      height = Number(getBlockWhereRescueItemsStarted()) + 1;
      rescue();
    });

    it("should record no curation, as there is no content to compare", () => {
      expect(curations.size).toBe(0);
    });
  });
});
