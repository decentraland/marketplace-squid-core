import { Network } from "@dcl/schemas";
import { createAccount } from "../../common/modules/account";
import { getAddresses } from "../../common/utils/addresses";
import {
  Account,
  Collection,
  Item,
  ItemType,
  Mint,
  Network as ModelNetwork,
} from "../../model";
import { trackSale } from "../modules/analytics";
import type { Block, Context, Transaction } from "../processor";
import type { StoreContractData } from "../state";
import type { PolygonInMemoryState, PolygonStoredData } from "../types";
import { handleMintNFT } from "./nft";

jest.mock("../modules/analytics", () => ({
  ...jest.requireActual("../modules/analytics"),
  trackSale: jest.fn(),
}));

const COLLECTION = "0x0000000000000000000000000000000000000c01";
const CREATOR = "0x0000000000000000000000000000000000000c0c";
const BENEFICIARY = "0x0000000000000000000000000000000000000b0b";
const NFT_ID = `${COLLECTION}-1`;
const MAX_UINT256 = BigInt(2) ** BigInt(256) - BigInt(1);

describe("handleMintNFT", () => {
  let mints: Map<string, Mint>;
  let item: Item;
  let minter: string;

  const mint = () =>
    handleMintNFT(
      {} as Context,
      {
        _beneficiary: BENEFICIARY,
        _tokenId: BigInt(1),
        _itemId: BigInt(0),
        _issuedId: BigInt(1),
        _caller: minter,
      } as never,
      { height: 1, timestamp: 1_700_000_000_000 } as unknown as Block,
      { hash: "0xtx" } as Transaction,
      COLLECTION,
      item,
      {
        counts: new Map(),
        collections: new Map([[COLLECTION, new Collection({ id: COLLECTION })]]),
        accounts: new Map<string, Account>([
          [`${CREATOR}-POLYGON`, createAccount(CREATOR, ModelNetwork.POLYGON)],
        ]),
        metadatas: new Map(),
        nfts: new Map(),
      } as unknown as PolygonStoredData,
      { mints } as unknown as PolygonInMemoryState,
      { fee: BigInt(25_000), feeOwner: CREATOR } as StoreContractData,
      {
        _trade: { received: [{ value: BigInt(100), beneficiary: CREATOR }] },
      } as never
    );

  beforeEach(() => {
    mints = new Map();
    item = new Item({
      id: `${COLLECTION}-0`,
      creator: CREATOR,
      beneficiary: CREATOR,
      blockchainId: BigInt(0),
      itemType: ItemType.wearable_v2,
      price: MAX_UINT256,
      uri: "https://example.com/item",
    });
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  describe("when the CollectionStore mints the item", () => {
    beforeEach(async () => {
      minter = getAddresses(Network.MATIC).CollectionStore;
      await mint();
    });

    it("should record a store mint at the item's price", () => {
      expect(mints.get(NFT_ID)).toEqual(
        expect.objectContaining({
          searchIsStoreMinter: true,
          searchPrimarySalePrice: MAX_UINT256,
        })
      );
    });

    it("should track the primary sale", () => {
      expect(trackSale).toHaveBeenCalledTimes(1);
    });

    it("should record the beneficiary as the address alone", () => {
      expect(mints.get(NFT_ID)?.beneficiary).toBe(BENEFICIARY);
    });
  });

  describe("when the off-chain marketplace mints the item", () => {
    beforeEach(async () => {
      minter = getAddresses(Network.MATIC).OffChainMarketplaceV3;
      await mint();
    });

    it("should not record a store mint, as the subgraph does not", () => {
      expect(mints.get(NFT_ID)).toEqual(
        expect.objectContaining({ searchIsStoreMinter: false })
      );
    });

    it("should leave the primary sale price empty", () => {
      expect(mints.get(NFT_ID)?.searchPrimarySalePrice).toBeUndefined();
    });

    it("should still track the primary sale", () => {
      expect(trackSale).toHaveBeenCalledTimes(1);
    });
  });
});
