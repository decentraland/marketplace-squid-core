import { NFT, Order, OrderStatus } from "../../model";
import type { BlockData } from "../processor";
import { handleOrderCreated } from "./marketplace";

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
