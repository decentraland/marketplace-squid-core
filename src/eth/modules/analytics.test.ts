import { createAccount } from "../../common/modules/account";
import { getOwner } from "../../common/utils/nft";
import { Account, NFT, Network } from "../../model";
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
