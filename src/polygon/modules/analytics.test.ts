import { createAccount } from "../../common/modules/account";
import { getOwner } from "../../common/utils/nft";
import {
  Account,
  AccountsDayData,
  Item,
  NFT,
  Network,
  SaleType,
} from "../../model";
import type { Block, Context } from "../processor";
import type { PolygonInMemoryState, PolygonStoredData } from "../types";
import { getOrCreateAccountsDayData } from "./accountsDayData";
import { loadAccount, trackSale } from "./analytics";

jest.mock("../../common/utils/nft", () => ({
  ...jest.requireActual("../../common/utils/nft"),
  getOwner: jest.fn(),
}));

const FEES_COLLECTOR = "0x0000000000000000000000000000000000000fee";

describe("loadAccount", () => {
  let accounts: Map<string, Account>;
  let get: jest.Mock;
  let ctx: Context;

  beforeEach(() => {
    accounts = new Map();
    get = jest.fn();
    ctx = { store: { get } } as unknown as Context;
  });

  describe("when the batch did not read an account the store holds", () => {
    let stored: Account;

    beforeEach(() => {
      stored = createAccount(FEES_COLLECTOR, Network.POLYGON);
      stored.earned = BigInt(500);
      get.mockResolvedValueOnce(stored);
    });

    it("should add to the stored account instead of a new one", async () => {
      const account = await loadAccount(ctx, accounts, FEES_COLLECTOR);
      account.earned = account.earned + BigInt(20);

      expect(account).toBe(stored);
      expect(accounts.get(`${FEES_COLLECTOR}-POLYGON`)?.earned).toBe(
        BigInt(520)
      );
    });

    it("should read it once per batch", async () => {
      await loadAccount(ctx, accounts, FEES_COLLECTOR);
      await loadAccount(ctx, accounts, FEES_COLLECTOR);

      expect(get).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the store holds no such account", () => {
    beforeEach(() => {
      get.mockResolvedValueOnce(undefined);
    });

    it("should create it", async () => {
      const account = await loadAccount(ctx, accounts, FEES_COLLECTOR);

      expect(account.id).toBe(`${FEES_COLLECTOR}-POLYGON`);
      expect(account.earned).toBe(BigInt(0));
    });
  });
});

describe("trackSale", () => {
  const CREATOR = "0x0000000000000000000000000000000000000c0c";
  const BUYER = "0x0000000000000000000000000000000000000b0b";
  const COLLECTION = "0x0000000000000000000000000000000000000c01";

  describe("when an item is minted and its creator was not read up front", () => {
    let stored: Account;
    let accounts: Map<string, Account>;

    beforeEach(async () => {
      stored = createAccount(CREATOR, Network.POLYGON);
      stored.earned = BigInt(500);
      stored.primarySales = 3;
      const get = jest.fn(async (_: unknown, id: string) =>
        id === stored.id ? stored : undefined
      );
      const ctx = { store: { get } } as unknown as Context;
      const item = new Item({
        id: `${COLLECTION}-0`,
        creator: CREATOR,
        beneficiary: CREATOR,
        rarity: "common",
        blockchainId: BigInt(0),
        collection: { id: COLLECTION } as Item["collection"],
        sales: 0,
        volume: BigInt(0),
        uniqueCollectors: [],
        uniqueCollectorsTotal: 0,
      });
      const nft = new NFT({
        id: `${COLLECTION}-1`,
        contractAddress: COLLECTION,
        tokenId: BigInt(1),
        category: "wearable" as NFT["category"],
        sales: 0,
        volume: BigInt(0),
      });
      accounts = new Map();
      const storedData = {
        counts: new Map(),
        nfts: new Map([[nft.id, nft]]),
        items: new Map([[item.id, item]]),
        accounts,
        analytics: new Map(),
        itemDayDatas: new Map(),
        accountsDayDatas: new Map(),
      } as unknown as PolygonStoredData;
      const inMemoryData = {
        sales: new Map(),
      } as unknown as PolygonInMemoryState;

      await trackSale(
        ctx,
        { height: 1, timestamp: 1_700_000_000_000 } as unknown as Block,
        storedData,
        inMemoryData,
        SaleType.mint,
        BUYER,
        CREATOR,
        CREATOR,
        item.id,
        nft.id,
        BigInt(100),
        BigInt(0),
        "0x0000000000000000000000000000000000000fee",
        BigInt(0),
        BigInt(1_700_000_000),
        "0xtx"
      );
    });

    it("should add the sale to the creator's stored account", () => {
      const creator = accounts.get(`${CREATOR}-POLYGON`);

      expect(creator).toBe(stored);
      expect(creator?.earned).toBe(BigInt(600));
      expect(creator?.primarySales).toBe(4);
    });
  });

  describe("when a sale is tracked", () => {
    const TRANSAK = "0xed038688ecf1193f8d9717eb3930f0bf0d745cb4";
    const RECEIVER = "0x0000000000000000000000000000000000000d0d";
    const TIMESTAMP = BigInt(1_700_000_000);
    const DAY = TIMESTAMP / BigInt(86400);

    let accounts: Map<string, Account>;
    let accountsDayDatas: Map<string, AccountsDayData>;
    let storedDayDatas: Map<string, AccountsDayData>;
    let item: Item;
    let ctx: Context;

    const track = (buyer: string) =>
      trackSale(
        ctx,
        { height: 1, timestamp: 1_700_000_000_000 } as unknown as Block,
        {
          counts: new Map(),
          nfts: new Map([
            [
              `${COLLECTION}-1`,
              new NFT({
                id: `${COLLECTION}-1`,
                contractAddress: COLLECTION,
                tokenId: BigInt(1),
                category: "wearable" as NFT["category"],
                sales: 0,
                volume: BigInt(0),
              }),
            ],
          ]),
          items: new Map([[item.id, item]]),
          accounts,
          analytics: new Map(),
          itemDayDatas: new Map(),
          accountsDayDatas,
        } as unknown as PolygonStoredData,
        { sales: new Map() } as unknown as PolygonInMemoryState,
        SaleType.mint,
        buyer,
        CREATOR,
        CREATOR,
        item.id,
        `${COLLECTION}-1`,
        BigInt(100),
        BigInt(0),
        FEES_COLLECTOR,
        BigInt(0),
        TIMESTAMP,
        "0xtx"
      );

    beforeEach(() => {
      accounts = new Map();
      accountsDayDatas = new Map();
      storedDayDatas = new Map();
      item = new Item({
        id: `${COLLECTION}-0`,
        creator: CREATOR,
        beneficiary: CREATOR,
        rarity: "unique",
        blockchainId: BigInt(0),
        collection: { id: COLLECTION } as Item["collection"],
        sales: 0,
        volume: BigInt(0),
        uniqueCollectors: [],
        uniqueCollectorsTotal: 0,
      });
      const get = jest.fn(async (_: unknown, id: string) =>
        storedDayDatas.get(id)
      );
      ctx = { store: { get } } as unknown as Context;
    });

    afterEach(() => {
      jest.resetAllMocks();
    });

    describe("and the old Axelar contract, which the subgraph also replaces by the NFT's owner, pays for it", () => {
      beforeEach(async () => {
        (getOwner as jest.Mock).mockResolvedValueOnce(RECEIVER);
        await track("0xea749fd6ba492dbc14c24fe8a3d08769229b896c");
      });

      it("should credit the purchase to the receiver", () => {
        expect(accounts.get(`${RECEIVER}-POLYGON`)?.purchases).toBe(1);
      });
    });

    describe("and the new Axelar contract, which the subgraph does not know, pays for it", () => {
      beforeEach(async () => {
        (getOwner as jest.Mock).mockResolvedValueOnce(RECEIVER);
        await track("0xad6cea45f98444a922a2b4fe96b8c90f0862d2f4");
      });

      // The subgraph credits the contract. The squid credits the receiver, as its Sale.buyer does:
      // an accepted difference.
      it("should credit the purchase to the receiver, as the sale's buyer", () => {
        expect(accounts.get(`${RECEIVER}-POLYGON`)?.purchases).toBe(1);
      });
    });

    describe("and a third party pays for the item it sends to someone else", () => {
      beforeEach(async () => {
        (getOwner as jest.Mock).mockResolvedValueOnce(RECEIVER);
        await track(TRANSAK);
      });

      it("should credit the purchase to the receiver's account", () => {
        expect(accounts.get(`${RECEIVER}-POLYGON`)).toEqual(
          expect.objectContaining({
            purchases: 1,
            spent: BigInt(100),
            creatorsSupported: [CREATOR],
            uniqueAndMythicItems: [item.id],
          })
        );
      });

      it("should not credit the purchase to the payer", () => {
        expect(accounts.has(`${TRANSAK}-POLYGON`)).toBe(false);
      });

      it("should count the receiver among the creator's collectors", () => {
        expect(accounts.get(`${CREATOR}-POLYGON`)?.uniqueCollectors).toEqual([
          RECEIVER,
        ]);
      });

      it("should count the receiver among the item's collectors", () => {
        expect(item.uniqueCollectors).toEqual([RECEIVER]);
      });

      it("should credit the purchase to the receiver's day", () => {
        expect(accountsDayDatas.get(`${DAY}-${RECEIVER}`)?.purchases).toBe(1);
      });
    });

    describe("and the buyer and the creator already have that day stored by an earlier batch", () => {
      beforeEach(async () => {
        const buyerDay = getOrCreateAccountsDayData(new Map(), TIMESTAMP, BUYER);
        buyerDay.purchases = 22;
        buyerDay.spent = BigInt(2200);
        storedDayDatas.set(buyerDay.id, buyerDay);
        const creatorDay = getOrCreateAccountsDayData(
          new Map(),
          TIMESTAMP,
          CREATOR
        );
        creatorDay.sales = 5;
        storedDayDatas.set(creatorDay.id, creatorDay);
        await track(BUYER);
      });

      it("should add the purchase to the buyer's stored day", () => {
        expect(accountsDayDatas.get(`${DAY}-${BUYER}`)).toEqual(
          expect.objectContaining({ purchases: 23, spent: BigInt(2300) })
        );
      });

      it("should add the sale to the creator's stored day", () => {
        expect(accountsDayDatas.get(`${DAY}-${CREATOR}`)?.sales).toBe(6);
      });
    });
  });
});
