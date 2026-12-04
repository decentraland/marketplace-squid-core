import { Network } from "@dcl/schemas";
import { getAddresses } from "../../common/utils/addresses";
import { buildCount } from "../modules/count";
import { Count } from "../../model";

export function handleInitializeWearablesV1(counts: Map<string, Count>): void {
  const addresses = getAddresses(Network.ETHEREUM);
  let count = buildCount(counts);

  const collectionsV1 = Object.values(addresses.collections);

  // Once, the first time, as the subgraph does. Its own `started` flag cannot tell here: the count is
  // created started, as the marketplace subgraph creates it. Nothing else counts collections on
  // Ethereum, so none counted yet means the first time.
  if (count.collectionTotal === 0) {
    count.collectionTotal += collectionsV1.length;
  }

  count.started = 1;
  counts.set(count.id, count);
}
