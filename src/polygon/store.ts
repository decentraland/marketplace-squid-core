import { In } from "typeorm";
import {
  Account,
  AnalyticsDayData,
  Bid,
  Count,
  NFT,
  Order,
  Wearable,
  Network as ModelNetwork,
  Collection,
  Item,
  Rarity,
  Metadata,
  Emote,
  ItemsDayData,
  AccountsDayData,
} from "../model";
import { Context } from "./processor";
import { PolygonInMemoryState, PolygonStoredData } from "./types";
import { findInChunks } from "../common/utils/store";

// Index a list of entities by their id into a Map for O(1) lookups.
const toMapById = <T extends { id: string }>(entities: T[]): Map<string, T> =>
  new Map(entities.map((entity) => [entity.id, entity]));

export const getStoredData = async (
  ctx: Context,
  ids: Pick<
    PolygonInMemoryState,
    | "accountIds"
    | "tokenIds"
    | "analyticsIds"
    | "bidIds"
    | "collectionIds"
    | "itemIds"
    | "itemDayDataIds"
  >
): Promise<PolygonStoredData> => {
  const { accountIds, tokenIds, analyticsIds, bidIds, collectionIds, itemIds, itemDayDataIds } =
    ids;

  // grab ids from all nfts to query
  const nftIds = [
    ...Array.from(tokenIds.entries())
      .map(([contractAddress, tokenId]) =>
        tokenId.map((id) => `${contractAddress}-${id}`)
      )
      .flat(),
  ];

  const itemIdsFlat = [
    ...Array.from(itemIds.entries())
      .map(([contractAddress, itemIds]) =>
        itemIds.map((id) => `${contractAddress}-${id}`)
      )
      .flat(),
  ];

  const metadataIds = [
    ...Array.from(itemIds.entries())
      .map(([contractAddress, tokenId]) =>
        tokenId.map((id) => `${contractAddress}-${id}`)
      )
      .flat(),
  ];

  // Independent read queries, issued together. Note these all run on the batch's
  // single Postgres connection, so Promise.all pipelines rather than truly
  // parallelizes them; it is still a small win over awaiting each in turn.
  const [
    nfts,
    analytics,
    itemDayDatas,
    counts,
    collections,
    bids,
    rarities,
    wearables,
    emotes,
    metadatas,
  ] = await Promise.all([
    // NFTs with relations
    findInChunks(nftIds, (chunk) =>
      ctx.store.find(NFT, {
        relations: {
          owner: true,
          activeOrder: true,
          metadata: true,
          item: true,
        },
        where: {
          id: In(chunk),
          network: ModelNetwork.POLYGON,
        },
      })
    ).then(toMapById),

    // Analytics
    findInChunks([...analyticsIds], (chunk) =>
      ctx.store.findBy(AnalyticsDayData, {
        id: In(chunk),
        network: ModelNetwork.POLYGON,
      })
    ).then(toMapById),

    // ItemDayDatas
    findInChunks([...itemDayDataIds], (chunk) =>
      ctx.store.findBy(ItemsDayData, {
        id: In(chunk),
      })
    ).then(toMapById),

    // Counts
    ctx.store
      .find(Count, {
        where: {
          network: ModelNetwork.POLYGON,
        },
      })
      .then(toMapById),

    // Collections
    findInChunks([...collectionIds], (chunk) =>
      ctx.store.find(Collection, {
        where: {
          network: ModelNetwork.POLYGON,
          id: In(chunk),
        },
      })
    ).then(toMapById),

    // Bids
    findInChunks([...bidIds], (chunk) =>
      ctx.store.find(Bid, {
        relations: {
          nft: true,
        },
        where: {
          id: In(chunk),
          network: ModelNetwork.POLYGON,
        },
      })
    ).then(toMapById),

    // Rarities
    ctx.store.find(Rarity).then(toMapById),

    // Wearables
    findInChunks([...itemIds], (chunk) =>
      ctx.store.find(Wearable, {
        where: {
          id: In(chunk),
          network: ModelNetwork.POLYGON,
        },
      })
    ).then(toMapById),

    // Emotes
    findInChunks([...itemIds], (chunk) =>
      ctx.store.find(Emote, {
        where: {
          id: In(chunk),
        },
      })
    ).then(toMapById),

    // Metadatas
    findInChunks(metadataIds, (chunk) =>
      ctx.store.find(Metadata, {
        relations: {
          emote: true,
          wearable: true,
        },
        where: {
          network: ModelNetwork.POLYGON,
          id: In(chunk),
        },
      })
    ).then(toMapById),
  ]);

  // These queries depend on NFTs result
  const nftItemIds = Array.from(nfts.values()).map((nft) => nft.item?.id);

  // Second round of reads, which depend on the NFT result above.
  const itemRelations = { collection: true, metadata: true };
  const [orders, items] = await Promise.all([
    // Orders (depends on nftIds)
    findInChunks(nftIds, (chunk) =>
      ctx.store.findBy(Order, {
        nft: In(chunk),
        network: ModelNetwork.POLYGON,
      })
    ).then(toMapById),

    // Items (depends on nftItemIds)
    Promise.all([
      findInChunks([...collectionIds], (chunk) =>
        ctx.store.find(Item, {
          relations: itemRelations,
          where: { collection: In(chunk), network: ModelNetwork.POLYGON },
        })
      ),
      findInChunks([...itemIdsFlat, ...nftItemIds], (chunk) =>
        ctx.store.find(Item, {
          relations: itemRelations,
          where: { id: In(chunk), network: ModelNetwork.POLYGON },
        })
      ),
    ])
      .then((found) => found.flat())
      .then(toMapById),
  ]);

  // Accounts query depends on items
  const itemRelatedAccounts = [
    ...Array.from(items.values()).map((item) => item.creator),
    ...Array.from(items.values()).map((item) => item.beneficiary),
  ];

  const accountIdsToLookFor = [...accountIds, ...itemRelatedAccounts].map(
    (id) => `${id}-${ModelNetwork.POLYGON}`
  );

  const accounts = await findInChunks(accountIdsToLookFor, (chunk) =>
    ctx.store.findBy(Account, {
      id: In(chunk),
      network: ModelNetwork.POLYGON,
    })
  ).then(toMapById);

  // An account's day is keyed by its address, which for a buyer paid for by a third party is known
  // only once the sale reads the NFT's owner. trackSale reads each one from the store as it needs it.
  const accountsDayDatas = new Map<string, AccountsDayData>();

  return {
    counts,
    accounts,
    collections,
    orders,
    bids,
    nfts,
    analytics,
    itemDayDatas,
    accountsDayDatas,
    items,
    wearables,
    emotes,
    metadatas,
    rarities,
  };
};
