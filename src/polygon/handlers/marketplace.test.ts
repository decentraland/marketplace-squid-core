import { Network } from "@dcl/schemas";
import { NFT, Order, OrderStatus } from "../../model";
import { getAddresses } from "../../common/utils/addresses";
import type { BlockData, Context } from "../processor";
import type { MarketplaceContractData, MarketplaceV2ContractData } from "../state";
import type { PolygonInMemoryState, PolygonStoredData } from "../types";
import { handleOrderCreated, handleOrderSuccessful } from "./marketplace";

const COLLECTION = "0x0000000000000000000000000000000000000c01";
const SELLER = "0x0000000000000000000000000000000000000b0b";
const MARKETPLACE = "0x0000000000000000000000000000000000000a0a";
const ORDER_ID = `0x${"54".repeat(32)}`;
const OTHER_ORDER_ID = `0x${"76".repeat(32)}`;

describe("handleOrderCreated", () => {
  let nft: NFT;
  let orders: Map<string, Order>;
  let orderId: string;

  const create = () =>
    handleOrderCreated(
      {
        id: orderId,
        assetId: BigInt(7),
        seller: SELLER,
        nftAddress: COLLECTION,
        priceInWei: BigInt(60),
        expiresAt: BigInt(1_900_000_000_000),
      } as never,
      { header: { height: 1, timestamp: 1_700_000_000_000 } } as unknown as BlockData,
      MARKETPLACE,
      "0xtx",
      orders,
      new Map([[nft.id, nft]]),
      new Map()
    );

  beforeEach(() => {
    nft = new NFT({ id: `${COLLECTION}-7` });
    orders = new Map();
    orderId = ORDER_ID;
    create();
  });

  describe("when the seller creates the same order again in the same block", () => {
    beforeEach(() => {
      orderId = ORDER_ID;
      create();
    });

    it("should leave the order cancelled, as the subgraph does", () => {
      expect(orders.get(ORDER_ID)?.status).toBe(OrderStatus.cancelled);
    });

    it("should keep the order as the NFT's open order", () => {
      expect(nft.searchOrderStatus).toBe(OrderStatus.open);
    });
  });

  describe("when the seller creates another order", () => {
    beforeEach(() => {
      orderId = OTHER_ORDER_ID;
      create();
    });

    it("should cancel the previous order", () => {
      expect(orders.get(ORDER_ID)?.status).toBe(OrderStatus.cancelled);
    });

    it("should leave the new order open", () => {
      expect(orders.get(OTHER_ORDER_ID)?.status).toBe(OrderStatus.open);
    });
  });
});

describe("handleOrderSuccessful", () => {
  let order: Order;
  let getMarketplaceV2ContractData: jest.Mock<Promise<MarketplaceV2ContractData>, []>;

  const sell = () =>
    handleOrderSuccessful(
      {} as Context,
      {
        id: ORDER_ID,
        assetId: BigInt(7),
        seller: SELLER,
        nftAddress: COLLECTION,
        totalPrice: BigInt(60),
        buyer: "0x0000000000000000000000000000000000000b0e",
      } as never,
      { header: { height: 1, timestamp: 1_700_000_000_000 } } as unknown as BlockData,
      "0xtx",
      { ownerCutPerMillion: BigInt(25000), owner: SELLER } as MarketplaceContractData,
      getMarketplaceV2ContractData,
      {
        orders: new Map([[ORDER_ID, order]]),
        nfts: new Map([[`${COLLECTION}-7`, new NFT({ id: `${COLLECTION}-7` })]]),
        accounts: new Map(),
      } as unknown as PolygonStoredData,
      {} as PolygonInMemoryState
    );

  beforeEach(() => {
    getMarketplaceV2ContractData = jest.fn().mockResolvedValue({
      feesCollectorCutPerMillion: BigInt(25000),
      feesCollector: SELLER,
      royaltiesCutPerMillion: BigInt(25000),
    });
    // The handler logs the NFT it has no item for; keep the test output to the assertions.
    jest.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("when the order was created on the first marketplace", () => {
    beforeEach(async () => {
      order = new Order({ id: ORDER_ID, marketplaceAddress: getAddresses(Network.MATIC).Marketplace });
      await sell();
    });

    it("should not read MarketplaceV2's fees, so a failed read cannot fail the batch", () => {
      expect(getMarketplaceV2ContractData).not.toHaveBeenCalled();
    });
  });

  describe("when the order was created on MarketplaceV2", () => {
    beforeEach(async () => {
      order = new Order({ id: ORDER_ID, marketplaceAddress: getAddresses(Network.MATIC).MarketplaceV2 });
      await sell();
    });

    it("should read MarketplaceV2's fees once", () => {
      expect(getMarketplaceV2ContractData).toHaveBeenCalledTimes(1);
    });
  });
});
