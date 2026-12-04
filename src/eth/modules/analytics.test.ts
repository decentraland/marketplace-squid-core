import { createAccount } from "../../common/modules/account";
import { getOwner } from "../../common/utils/nft";
import { Account, Item, NFT, Network, Sale } from "../../model";
import type { Block, Context } from "../processor";
import { trackSale } from "./analytics";

jest.mock("../../common/utils/nft", () => ({
  ...jest.requireActual("../../common/utils/nft"),
  getOwner: jest.fn(),
}));

const AXELAR = "0xea749fd6ba492dbc14c24fe8a3d08769229b896c";
const RECEIVER = "0x0000000000000000000000000000000000000d0d";
const SELLER = "0x0000000000000000000000000000000000000e0e";
const CONTRACT = "0x0000000000000000000000000000000000000c01";

describe("when a third party pays for an NFT it sends to someone else", () => {
  let accounts: Map<string, Account>;
  let stored: Account;

  beforeEach(async () => {
    stored = createAccount(RECEIVER, Network.ETHEREUM);
    stored.purchases = 4;
    const get = jest.fn(async (_: unknown, id: string) =>
      id === stored.id ? stored : undefined
    );
    accounts = new Map();
    (getOwner as jest.Mock).mockResolvedValueOnce(RECEIVER);
    const nft = new NFT({
      id: `${CONTRACT}-1`,
      contractAddress: CONTRACT,
      tokenId: BigInt(1),
      sales: 0,
      volume: BigInt(0),
    });

    await trackSale(
      { store: { get } } as unknown as Context,
      { height: 1, timestamp: 1_700_000_000_000 } as unknown as Block,
      "order",
      AXELAR,
      SELLER,
      nft.id,
      BigInt(100),
      BigInt(0),
      BigInt(1_700_000_000),
      "0xtx",
      new Map([[nft.id, nft]]),
      new Map(),
      accounts,
      new Map(),
      new Map(),
      new Map()
    );
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  it("should add the purchase to the receiver's stored account", () => {
    expect(accounts.get(`${RECEIVER}-ETHEREUM`)).toEqual(
      expect.objectContaining({ purchases: 5, spent: BigInt(100) })
    );
  });

  it("should not credit the purchase to the payer", () => {
    expect(accounts.has(`${AXELAR}-ETHEREUM`)).toBe(false);
  });
});

describe("when a V1 wearable is sold on Ethereum", () => {
  const BUYER = "0x0000000000000000000000000000000000000b0b";
  const OWNER = "0x9a6ebe7e2a7722f8200d0ffb63a1f6406a0d7dce";
  const ITEM_ID = `${CONTRACT}-funny_skull_mask`;

  let item: Item;
  let items: Map<string, Item>;
  let sales: Map<string, Sale>;

  beforeEach(async () => {
    item = new Item({
      id: ITEM_ID,
      sales: 2,
      volume: BigInt(300),
      uniqueCollectors: [SELLER],
      uniqueCollectorsTotal: 1,
      blockchainId: BigInt(0),
    });
    items = new Map([[ITEM_ID, item]]);
    sales = new Map();
    const nft = new NFT({
      id: `${CONTRACT}-7`,
      contractAddress: CONTRACT,
      tokenId: BigInt(7),
      category: "wearable" as NFT["category"],
      item: new Item({ id: ITEM_ID }),
      sales: 0,
      volume: BigInt(0),
    });

    await trackSale(
      { store: { get: jest.fn() } } as unknown as Context,
      { height: 1, timestamp: 1_700_000_000_000 } as unknown as Block,
      "order",
      BUYER,
      SELLER,
      nft.id,
      BigInt(1000),
      BigInt(25_000),
      BigInt(1_700_000_000),
      "0xtx",
      new Map([[nft.id, nft]]),
      sales,
      new Map(),
      new Map(),
      new Map(),
      items,
      OWNER
    );
  });

  it("should record the sale's fees as the collections subgraph does", () => {
    const [sale] = [...sales.values()];
    expect({
      beneficiary: Buffer.from(sale.beneficiary!).toString("hex"),
      feesCollector: Buffer.from(sale.feesCollector!).toString("hex"),
      feesCollectorCut: sale.feesCollectorCut,
      royaltiesCut: sale.royaltiesCut,
    }).toEqual({
      beneficiary: SELLER.slice(2),
      feesCollector: OWNER.slice(2),
      feesCollectorCut: BigInt(25),
      royaltiesCut: BigInt(0),
    });
  });

  it("should add the sale to the batch's copy of the item", () => {
    expect(items.get(ITEM_ID)).toEqual(
      expect.objectContaining({
        sales: 3,
        volume: BigInt(1300),
        soldAt: BigInt(1_700_000_000),
        uniqueCollectors: [SELLER, BUYER],
        uniqueCollectorsTotal: 2,
      })
    );
  });
});

describe("when a V1 wearable whose item the batch did not read is sold on Ethereum", () => {
  const BUYER = "0x0000000000000000000000000000000000000b0b";
  const ITEM_ID = `${CONTRACT}-funny_skull_mask`;

  let stored: Item;
  let items: Map<string, Item>;
  let findOne: jest.Mock;

  beforeEach(async () => {
    stored = new Item({
      id: ITEM_ID,
      sales: 2,
      volume: BigInt(300),
      uniqueCollectors: [],
      uniqueCollectorsTotal: 0,
      blockchainId: BigInt(0),
    });
    findOne = jest.fn().mockResolvedValueOnce(stored);
    items = new Map();
    const nft = new NFT({
      id: `${CONTRACT}-7`,
      contractAddress: CONTRACT,
      tokenId: BigInt(7),
      category: "wearable" as NFT["category"],
      item: new Item({ id: ITEM_ID }),
      sales: 0,
      volume: BigInt(0),
    });

    await trackSale(
      { store: { get: jest.fn(), findOne } } as unknown as Context,
      { height: 1, timestamp: 1_700_000_000_000 } as unknown as Block,
      "order",
      BUYER,
      SELLER,
      nft.id,
      BigInt(1000),
      BigInt(25_000),
      BigInt(1_700_000_000),
      "0xtx",
      new Map([[nft.id, nft]]),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      items
    );
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  it("should read the whole item, with its relations", () => {
    expect(findOne).toHaveBeenCalledWith(
      Item,
      expect.objectContaining({
        relations: { collection: true, metadata: true },
      })
    );
  });

  it("should add the sale to the stored item and save that one", () => {
    expect(items.get(ITEM_ID)).toBe(stored);
    expect(stored.sales).toBe(3);
  });
});

describe("when Transak pays for an NFT it sends to someone else on Ethereum", () => {
  const TRANSAK = "0xed038688ecf1193f8d9717eb3930f0bf0d745cb4";
  let accounts: Map<string, Account>;
  let sales: Map<string, Sale>;

  beforeEach(async () => {
    accounts = new Map();
    sales = new Map();
    (getOwner as jest.Mock).mockResolvedValueOnce(RECEIVER);
    const nft = new NFT({
      id: `${CONTRACT}-1`,
      contractAddress: CONTRACT,
      tokenId: BigInt(1),
      sales: 0,
      volume: BigInt(0),
    });

    await trackSale(
      { store: { get: jest.fn() } } as unknown as Context,
      { height: 1, timestamp: 1_700_000_000_000 } as unknown as Block,
      "order",
      TRANSAK,
      SELLER,
      nft.id,
      BigInt(100),
      BigInt(0),
      BigInt(1_700_000_000),
      "0xtx",
      new Map([[nft.id, nft]]),
      sales,
      accounts,
      new Map(),
      new Map(),
      new Map()
    );
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  it("should record the receiver as the buyer and credit the purchase to it, as the marketplace subgraph does", () => {
    const [sale] = [...sales.values()];
    expect({ buyer: sale.buyer, purchases: accounts.get(`${RECEIVER}-ETHEREUM`)?.purchases }).toEqual({
      buyer: RECEIVER,
      purchases: 1,
    });
  });
});

describe("when the off-chain marketplace's sale is tracked on Ethereum", () => {
  let sales: Map<string, Sale>;

  beforeEach(async () => {
    sales = new Map();
    const nft = new NFT({
      id: `${CONTRACT}-1`,
      contractAddress: CONTRACT,
      tokenId: BigInt(1),
      sales: 0,
      volume: BigInt(0),
    });

    await trackSale(
      { store: { get: jest.fn() } } as unknown as Context,
      { height: 1, timestamp: 1_700_000_000_000 } as unknown as Block,
      "order",
      RECEIVER,
      SELLER,
      nft.id,
      BigInt(1000),
      BigInt(25_000),
      BigInt(1_700_000_000),
      "0xtx",
      new Map([[nft.id, nft]]),
      sales,
      new Map(),
      new Map(),
      new Map(),
      new Map()
    );
  });

  it("should keep none of the fields the collections subgraph keeps on its own sales", () => {
    const [sale] = [...sales.values()];
    expect([sale.beneficiary, sale.feesCollector, sale.feesCollectorCut, sale.royaltiesCut, sale.royaltiesCollector]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});
