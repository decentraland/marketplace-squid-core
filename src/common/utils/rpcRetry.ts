import { RetryError, RpcError } from "@subsquid/rpc-client";

/** A JSON-RPC error as the RPC client hands it to `validateError`. */
type RpcErrorInfo = { code: number; message: string; data?: unknown };

/**
 * Errors with which a node says it does not hold the state a read asks for, rather than that the read
 * fails. An RPC URL spreads reads over many nodes, and some keep old state while others have pruned it:
 * the same historical eth_call can succeed on one node and fail on the next. Seen on Amoy through
 * rpc.decentraland.org, where both providers' nodes near us-east-1 answer some reads of state months
 * old with `getStateObject (…) error: account … is not found`, and the same reads succeed when asked
 * again. A revert is not one of these: it is the read's own answer, and it is never asked again.
 */
const STATE_UNAVAILABLE = [
  /getStateObject \([0-9a-f]*\) error: account 0x[0-9a-f]+ is not found/i,
  /missing trie node/i,
  /header not found/i,
  // A read pinned by hash (EIP-1898) to a block the node has not reached yet.
  /header for hash not found/i,
];

/** How many times a read is asked again, after a node could not serve it or the connection failed. */
export const RPC_RETRY_ATTEMPTS = 20;

/**
 * The pauses the client takes after consecutive failures, shorter than its default (which reaches 20 s):
 * a read a node could not serve lands on another node right away, so a long pause only slows the batch.
 */
export const RPC_RETRY_SCHEDULE = [10, 50, 100, 250, 500, 1000];

/**
 * Whether an RPC error says the node did not hold the state the read asked for. A revert never does,
 * whatever its reason says: it is the read's own answer.
 */
export const isStateUnavailable = (error: RpcErrorInfo): boolean => {
  const message = error.message ?? "";
  if (error.code === 3 || /^execution reverted/i.test(message)) return false;
  return STATE_UNAVAILABLE.some((pattern) => pattern.test(message));
};

/**
 * The `validateError` of every contract read: a read a node could not serve is asked again (the client
 * retries on a `RetryError`, up to its retry attempts); any other error is thrown as the client throws it
 * without a validator, so a revert still reaches the caller as an `RpcError`.
 */
export const retryWhenStateUnavailable = (error: RpcErrorInfo): never => {
  if (isStateUnavailable(error)) {
    throw new RetryError(`the node does not hold the state: ${error.message}`);
  }
  throw new RpcError(error as ConstructorParameters<typeof RpcError>[0]);
};
