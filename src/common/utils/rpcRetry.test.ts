import { RetryError, RpcClient, RpcError } from "@subsquid/rpc-client";
import {
  isStateUnavailable,
  retryWhenStateUnavailable,
} from "./rpcRetry";

const STATE_UNAVAILABLE_MESSAGE =
  "getStateObject (0000000000000000000000000000000000000000) error: account 0x0000000000000000000000000000000000000000 is not found";

describe("when telling whether a node did not hold the state", () => {
  it("should say so for a getStateObject account not found", () => {
    expect(isStateUnavailable({ code: -32000, message: STATE_UNAVAILABLE_MESSAGE })).toBe(true);
  });

  it("should say so for a missing trie node", () => {
    expect(isStateUnavailable({ code: -32000, message: "missing trie node 1234abcd (path )" })).toBe(true);
  });

  it("should say so for a header not found", () => {
    expect(isStateUnavailable({ code: -32000, message: "header not found" })).toBe(true);
  });

  it("should say so for a header for hash not found", () => {
    expect(isStateUnavailable({ code: -32000, message: "header for hash not found" })).toBe(true);
  });

  it("should not say so for a revert", () => {
    expect(isStateUnavailable({ code: 3, message: "execution reverted" })).toBe(false);
  });

  it("should not say so for a revert whose reason reads like a state error", () => {
    expect(isStateUnavailable({ code: 3, message: "execution reverted: header not found" })).toBe(false);
  });

  it("should not say so for a -32000 revert whose reason reads like a state error", () => {
    expect(isStateUnavailable({ code: -32000, message: "execution reverted: missing trie node" })).toBe(false);
  });
});

describe("when validating an RPC error", () => {
  describe("and the node did not hold the state", () => {
    it("should throw a RetryError, so the client asks again", () => {
      expect(() =>
        retryWhenStateUnavailable({ code: -32000, message: STATE_UNAVAILABLE_MESSAGE })
      ).toThrow(RetryError);
    });
  });

  describe("and the read reverted", () => {
    let thrown: unknown;

    beforeEach(() => {
      try {
        retryWhenStateUnavailable({ code: 3, message: "execution reverted", data: "0x" });
      } catch (e) {
        thrown = e;
      }
    });

    it("should throw the RpcError the client throws without a validator", () => {
      expect(thrown).toBeInstanceOf(RpcError);
      expect((thrown as RpcError).code).toBe(3);
      expect((thrown as RpcError).message).toBe("execution reverted");
    });
  });
});

describe("when an RPC client reads through nodes that answer with errors", () => {
  let answers: object[];
  let received: number;
  let client: RpcClient;

  beforeEach(() => {
    received = 0;
    client = new RpcClient({
      url: "http://127.0.0.1:1",
      retryAttempts: 5,
      retrySchedule: [1],
    });
    // The client's own connection, in place of the HTTP one: each call gets the next answer.
    (client as any).con = {
      call: async (call: { id: number }) => {
        const answer = answers[Math.min(received, answers.length - 1)];
        received += 1;
        return { jsonrpc: "2.0", id: call.id, ...answer };
      },
      connect: async () => undefined,
      close: () => undefined,
    };
  });

  afterEach(() => {
    client.close();
  });

  describe("and the first nodes did not hold the state", () => {
    let result: string;

    beforeEach(async () => {
      answers = [
        { error: { code: -32000, message: STATE_UNAVAILABLE_MESSAGE } },
        { error: { code: -32000, message: STATE_UNAVAILABLE_MESSAGE } },
        { result: "0x61a8" },
      ];
      result = await client.call("eth_call", [{ to: "0x01", data: "0x02" }, "0x1"], {
        validateError: retryWhenStateUnavailable,
      });
    });

    it("should ask again until a node answers", () => {
      expect(received).toBe(3);
    });

    it("should resolve with that answer", () => {
      expect(result).toBe("0x61a8");
    });
  });

  describe("and no node holds the state", () => {
    let thrown: unknown;

    beforeEach(async () => {
      answers = [{ error: { code: -32000, message: STATE_UNAVAILABLE_MESSAGE } }];
      thrown = await client
        .call("eth_call", [{ to: "0x01", data: "0x02" }, "0x1"], {
          validateError: retryWhenStateUnavailable,
        })
        .catch((e) => e);
    });

    it("should ask as many times as its retry attempts allow, and once more", () => {
      expect(received).toBe(6);
    });

    it("should reject with a RetryError that keeps the node's message and the call, so the batch fails as it did before", () => {
      expect(thrown).toBeInstanceOf(RetryError);
      expect((thrown as Error).message).toContain(STATE_UNAVAILABLE_MESSAGE);
      expect(thrown).toEqual(
        expect.objectContaining({ rpcMethod: "eth_call", rpcParams: [{ to: "0x01", data: "0x02" }, "0x1"] })
      );
    });
  });

  describe("and the read reverted", () => {
    let thrown: unknown;

    beforeEach(async () => {
      answers = [{ error: { code: 3, message: "execution reverted", data: "0x" } }];
      thrown = await client
        .call("eth_call", [{ to: "0x01", data: "0x02" }, "0x1"], {
          validateError: retryWhenStateUnavailable,
        })
        .catch((e) => e);
    });

    it("should not ask again", () => {
      expect(received).toBe(1);
    });

    it("should reject with the RpcError", () => {
      expect(thrown).toBeInstanceOf(RpcError);
    });
  });

  describe("and the read reverted with a reason that reads like a state error", () => {
    let thrown: unknown;

    beforeEach(async () => {
      answers = [{ error: { code: 3, message: "execution reverted: header not found", data: "0x" } }];
      thrown = await client
        .call("eth_call", [{ to: "0x01", data: "0x02" }, "0x1"], {
          validateError: retryWhenStateUnavailable,
        })
        .catch((e) => e);
    });

    it("should not ask again", () => {
      expect(received).toBe(1);
    });

    it("should reject with the RpcError", () => {
      expect(thrown).toBeInstanceOf(RpcError);
      expect((thrown as RpcError).code).toBe(3);
    });
  });
});
