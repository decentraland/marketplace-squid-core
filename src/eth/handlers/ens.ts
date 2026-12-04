import { toAsciiLowerCase } from "../../common/utils/text";
import { Network } from "@dcl/schemas";
import { NameRegisteredEventArgs } from "../../abi/DCLRegistrar";
import { getAddresses } from "../../common/utils/addresses";
import { stripNul } from "../../common/utils/utils";
import {
  Account,
  AnalyticsDayData,
  Category,
  ENS,
  NFT,
  Network as ModelNetwork,
} from "../../model";
import { getNFTId } from "../../common/utils";
import {
  createAccount,
  createOrLoadAccount,
} from "../../common/modules/account";
import { NameBoughtEventArgs } from "../../abi/DCLControllerV2";
import { getOrCreateAnalyticsDayData } from "../../common/modules/analytics";

export function handleNameRegistered(
  event: NameRegisteredEventArgs,
  ensMap: Map<string, ENS>,
  nfts: Map<string, NFT>,
  accounts: Map<string, Account>,
  orderHash?: string
): void {
  const { _labelHash, _caller, _subdomain, _createdDate, _beneficiary } = event;
  const tokenId = BigInt(_labelHash);

  const addresses = getAddresses(Network.ETHEREUM);
  const id = getNFTId(addresses.DCLRegistrar, tokenId.toString(), Category.ens);

  const ens = new ENS({ id });
  ens.tokenId = BigInt(tokenId);
  let caller = accounts.get(`${_caller}-${ModelNetwork.ETHEREUM}`);
  if (!caller) {
    caller = createAccount(_caller);
    accounts.set(`${_caller}-${ModelNetwork.ETHEREUM}`, caller);
  }
  // The batch handles names after every transfer, so the token's owner is already the one after this
  // batch. The caller is only the owner when it kept the token: a router that registers and then hands
  // the name over in the same transaction is not.
  ens.owner = nfts.get(id)?.owner ?? caller;
  ens.caller = _caller;
  ens.beneficiary = _beneficiary;
  ens.labelHash = _labelHash;
  ens.subdomain = stripNul(_subdomain);
  ens.createdAt = _createdDate;

  // Store orderHash if provided (from Squid Router CORAL flow)
  if (orderHash) {
    ens.orderHash = orderHash;
  }

  ensMap.set(id, ens);

  const nft = nfts.get(id) || new NFT({ id });
  nft.name = ens.subdomain;
  nft.network = ModelNetwork.ETHEREUM;
  nft.searchText = toAsciiLowerCase(ens.subdomain);
  nfts.set(id, nft);

  createOrLoadAccount(accounts, _caller);
}

export function handleNameBought(
  event: NameBoughtEventArgs,
  timestamp: bigint,
  analytics: Map<string, AnalyticsDayData>
): void {
  const { _price } = event;
  const analyticsDayData = getOrCreateAnalyticsDayData(timestamp, analytics);

  analyticsDayData.daoEarnings = analyticsDayData.daoEarnings + _price;

  analytics.set(analyticsDayData.id, analyticsDayData);
}
