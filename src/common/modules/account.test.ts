import { Account, Network } from "../../model";
import { createAccount } from "./account";

describe("when an account is created", () => {
  let account: Account;

  beforeEach(() => {
    account = createAccount(
      "0x0000000000000000000000000000000000000b0b",
      Network.POLYGON
    );
  });

  it("should leave its committee membership unknown, as the subgraph does", () => {
    expect(account.isCommitteeMember).toBeNull();
  });
});
