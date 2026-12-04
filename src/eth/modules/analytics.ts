import { ZERO_ADDRESS, createOrLoadAccount } from "../../common/modules/account";
import { updateUniqueCollectorsSet } from "../../polygon/modules/accountsDayData";
import { ONE_MILLION } from "../../common/utils/utils";
import {
  Account,
  AnalyticsDayData,
  Count,
  Item,
  NFT,
  Network,
  Sale,
  SaleType,
} from "../../model";
import { buildCountFromSale } from "./count";
import { getOrCreateAnalyticsDayData } from "../../common/modules/analytics";
import { getOwner } from "../../common/utils/nft";
import { getOperation } from "../../polygon/modules/analytics";
import { Block, Context } from "../processor";

export let BID_SALE_TYPE = "bid";
export let ORDER_SALE_TYPE = "order";

// check if the buyer in a sale was a third party provider (to pay with credit card, cross chain, etc)
export function isThirdPartySale(buyer: string): boolean {
  if (
    buyer == "0xed038688ecf1193f8d9717eb3930f0bf0d745cb4" || // Transak, which the Ethereum subgraphs also treat as a third party
    buyer == "0xea749fd6ba492dbc14c24fe8a3d08769229b896c" || // Axelar Ethereum old contract
    buyer == "0xad6cea45f98444a922a2b4fe96b8c90f0862d2f4" // Axelar Ethereum new contract
  ) {
    return true;
  }
  return false;
}

export async function trackSale(
  ctx: Context,
  block: Block,
  type: string,
  buyer: string,
  seller: string,
  nftId: string,
  price: bigint,
  feesCollectorCut: bigint,
  timestamp: bigint,
  txHash: string,
  nfts: Map<string, NFT>,
  sales: Map<string, Sale>,
  accounts: Map<string, Account>,
  analytics: Map<string, AnalyticsDayData>,
  counts: Map<string, Count>,
  items: Map<string, Item>,
  feesCollector: string | null = null
): Promise<void> {
  // ignore zero price sales
  if (price === BigInt(0)) {
    console.log("INFO: ignoring zero price sale");
    return;
  }

  // count sale
  const count = buildCountFromSale(price, feesCollectorCut, counts);
  counts.set(count.id, count);

  // load entities
  const nft = nfts.get(nftId);

  // save sale
  const saleId = `${BigInt(count.salesTotal).toString()}-${Network.ETHEREUM}`;
  const sale = new Sale({ id: saleId });
  sale.type = type as SaleType;
  sale.seller = seller;
  sale.price = price;
  // What the collections subgraph keeps on a sale of the Marketplace or the ERC721Bid, the only ones
  // that name the contract's owner: the seller is its beneficiary, that owner collects the cut, and
  // nothing goes to royalties on Ethereum. The off-chain marketplace's sales, which no subgraph has,
  // keep none of these.
  if (feesCollector) {
    sale.beneficiary = Buffer.from(seller.slice(2), "hex");
    sale.feesCollectorCut = (feesCollectorCut * price) / ONE_MILLION;
    sale.feesCollector = Buffer.from(feesCollector.slice(2), "hex");
    sale.royaltiesCut = BigInt(0);
    sale.royaltiesCollector = Buffer.from(ZERO_ADDRESS.slice(2), "hex");
  }
  let item: Item | undefined | null;
  if (nft) {
    sale.realBuyer = buyer;
    sale.operation = getOperation(buyer);
    sale.buyer = isThirdPartySale(buyer)
      ? await getOwner(ctx, block, nft.contractAddress, nft.tokenId)
      : buyer;
    sale.nft = nft;
    sale.searchTokenId = nft.tokenId;
    sale.searchContractAddress = nft.contractAddress;
    sale.searchCategory = nft.category;

    // Add item information if available (for wearables)
    // First try nft.item (loaded relation), then try items map
    item = nft.item;
    if (
      !item &&
      nft.itemBlockchainId !== undefined &&
      nft.itemBlockchainId !== null
    ) {
      // Try to find item in the items map using the NFT's collection and itemBlockchainId
      // Item ID format is typically: collectionAddress-blockchainId
      const itemId = `${nft.contractAddress}-${nft.itemBlockchainId}`;
      item = items.get(itemId);
    }

    if (item) {
      // The batch's own copy keeps what this batch already changed on the item. Without one, read
      // it whole: the NFT's relation lacks the item's own relations, and saving it would clear them.
      let batchItem = items.get(item.id);
      if (!batchItem) {
        batchItem =
          (await ctx.store.findOne(Item, {
            where: { id: item.id },
            relations: { collection: true, metadata: true },
          })) ?? undefined;
        if (batchItem) items.set(batchItem.id, batchItem);
      }
      sale.item = item;
      sale.searchItemId = item.blockchainId;
      item = batchItem;
    }
  } else {
    console.log("ERROR: NFT not found for sale", nftId);
  }
  sale.timestamp = timestamp;
  sale.txHash = txHash;
  sale.network = Network.ETHEREUM;
  sales.set(saleId, sale);

  // The sale credits its purchase to the account that receives the NFT, as the subgraph does: a third
  // party that pays for it is not the buyer. That receiver comes from the NFT's owner, so the batch
  // may not have read its account up front, and a new one would replace the stored one.
  const receiver = sale.buyer ?? buyer;
  const receiverId = `${receiver}-${Network.ETHEREUM}`;
  if (!accounts.has(receiverId)) {
    const stored = await ctx.store.get(Account, receiverId);
    if (stored) accounts.set(receiverId, stored);
  }

  // update buyer account
  const buyerAccount = createOrLoadAccount(accounts, receiver);
  if (buyerAccount) {
    buyerAccount.purchases += 1;
    buyerAccount.spent = buyerAccount.spent + price;
    // accounts.set(buyer, buyerAccount);
  }

  // update seller account
  const sellerAccount = createOrLoadAccount(accounts, seller);
  if (sellerAccount) {
    sellerAccount.sales += 1;
    sellerAccount.earned = sellerAccount.earned + price;
    // accounts.set(seller, sellerAccount);
  }

  // update item, as the collections subgraph does
  if (item) {
    item.soldAt = timestamp;
    item.sales += 1;
    item.volume = item.volume + price;
    item.updatedAt = timestamp;
    item.uniqueCollectors = updateUniqueCollectorsSet(
      item.uniqueCollectors,
      receiver
    );
    item.uniqueCollectorsTotal = item.uniqueCollectors.length;
    items.set(item.id, item);
  }

  // update nft
  if (nft) {
    nft.soldAt = timestamp;
    nft.sales += 1;
    nft.volume = nft.volume + price;
    nft.updatedAt = timestamp;
    nfts.set(nftId, nft);
  }

  const analyticsDayData = updateAnalyticsDayData(
    sale,
    feesCollectorCut,
    analytics
  );
  analytics.set(analyticsDayData.id, analyticsDayData);
}

// export function getOrCreateAnalyticsDayData(
//   blockTimestamp: bigint,
//   analytics: Map<string, AnalyticsDayData>
// ): AnalyticsDayData {
//   const timestamp = blockTimestamp;
//   const dayID = timestamp / BigInt(86400); // unix timestamp for start of day / 86400 giving a unique day index
//   const dayStartTimestamp = dayID * BigInt(86400);
//   let analyticsDayData = analytics.get(dayID.toString());
//   if (analyticsDayData == null) {
//     analyticsDayData = new AnalyticsDayData({ id: dayID.toString() });
//     analyticsDayData.date = +dayStartTimestamp.toString(); // unix timestamp for start of day
//     analyticsDayData.sales = 0;
//     analyticsDayData.volume = BigInt(0);
//     analyticsDayData.creatorsEarnings = BigInt(0); // won't be used at all, the bids and transfer from here have no fees for creators
//     analyticsDayData.daoEarnings = BigInt(0);
//   }
//   return analyticsDayData;
// }

export function updateAnalyticsDayData(
  sale: Sale,
  feesCollectorCut: bigint,
  analytics: Map<string, AnalyticsDayData>
): AnalyticsDayData {
  const analyticsDayData = getOrCreateAnalyticsDayData(
    sale.timestamp,
    analytics
  );
  analyticsDayData.sales += 1;
  analyticsDayData.volume = analyticsDayData.volume + sale.price;
  analyticsDayData.daoEarnings =
    analyticsDayData.daoEarnings +
    (feesCollectorCut * sale.price) / ONE_MILLION;

  return analyticsDayData;
}
