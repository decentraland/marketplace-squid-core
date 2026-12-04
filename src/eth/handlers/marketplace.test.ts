import { Network } from "@dcl/schemas";
import { getAddresses } from "../../common/utils/addresses";
import { NFT, Order, OrderStatus } from "../../model";
import type { BlockData } from "../processor";
import { handleOrderCreated } from "./marketplace";

const SELLER = "0x0000000000000000000000000000000000000b0b";
const ORDER_ID = `0x${"54".repeat(32)}`;
const OTHER_ORDER_ID = `0x${"76".repeat(32)}`;

describe("handleOrderCreated", () => {
  let estateRegistry: string;
  let nft: NFT;
  let orders: Map<string, Order>;
  let orderId: string;

  const create = () =>
    handleOrderCreated(
      {
        id: orderId,
        assetId: BigInt(4062),
        seller: SELLER,
        nftAddress: estateRegistry,
        priceInWei: BigInt(60),
        expiresAt: BigInt(1_651_622_400_000),
      } as never,
      { header: { height: 12_555_084, timestamp: 1_622_636_690_000 } } as unknown as BlockData,
      getAddresses(Network.ETHEREUM).Marketplace,
      "0xtx",
      orders,
      new Map([[nft.id, nft]]),
      new Map()
    );

  beforeEach(() => {
    estateRegistry = getAddresses(Network.ETHEREUM).EstateRegistry;
    nft = new NFT({ id: `estate-${estateRegistry}-4062` });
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
