import { ChainId, Network } from "@dcl/schemas";
import { getAddresses } from "../../common/utils/addresses";
import { Count } from "../../model";
import { buildCount } from "../modules/count";
import { handleInitializeWearablesV1 } from "./collection";

describe("when a V1 collection's ownership changes", () => {
  let chainId: string | undefined;
  let counts: Map<string, Count>;
  let collectionsV1: number;

  beforeEach(() => {
    chainId = process.env.ETHEREUM_CHAIN_ID;
    process.env.ETHEREUM_CHAIN_ID = ChainId.ETHEREUM_MAINNET.toString();
    collectionsV1 = Object.values(getAddresses(Network.ETHEREUM).collections).length;
    counts = new Map();
  });

  afterEach(() => {
    if (chainId === undefined) delete process.env.ETHEREUM_CHAIN_ID;
    else process.env.ETHEREUM_CHAIN_ID = chainId;
  });

  describe("and it is the first time", () => {
    beforeEach(() => {
      handleInitializeWearablesV1(counts);
    });

    it("should count every V1 collection", () => {
      expect(buildCount(counts).collectionTotal).toBe(collectionsV1);
    });
  });

  describe("and the count has already started", () => {
    beforeEach(() => {
      handleInitializeWearablesV1(counts);
      handleInitializeWearablesV1(counts);
    });

    it("should not count the collections again", () => {
      expect(buildCount(counts).collectionTotal).toBe(collectionsV1);
    });
  });
});
