/**
 * Compares ids byte by byte, as graph-node does, so ordering and range filters on them (`orderBy: id`,
 * `id_gt`) match the subgraphs. The database default collation (en_US) skips punctuation, which puts
 * ids such as `<collection>-<tokenId>-<bidder>` or the named items of the first collections in another
 * order. Only identifiers change: names and other text keep the default collation, which readers of
 * this schema sort by for people.
 *
 * The generated entities declare no collation, so `squid-typeorm-migration generate` may propose
 * reverting these columns: such a migration must not be kept.
 */
const COLUMNS = [
    ["account", "id", "character varying"],
    ["accounts_day_data", "id", "character varying"],
    ["analytics_day_data", "id", "character varying"],
    ["bid", "blockchain_id", "text"],
    ["bid", "id", "character varying"],
    ["bid", "nft_id", "character varying"],
    ["collection", "id", "character varying"],
    ["count", "id", "character varying"],
    ["curation", "collection_id", "character varying"],
    ["curation", "curator_id", "character varying"],
    ["curation", "id", "character varying"],
    ["curation", "item_id", "character varying"],
    ["data", "estate_id", "character varying"],
    ["data", "id", "character varying"],
    ["data", "parcel_id", "character varying"],
    ["emote", "id", "character varying"],
    ["ens", "id", "character varying"],
    ["ens", "owner_id", "character varying"],
    ["estate", "data_id", "character varying"],
    ["estate", "id", "character varying"],
    ["estate", "owner_id", "character varying"],
    ["item", "collection_id", "character varying"],
    ["item", "id", "character varying"],
    ["item", "metadata_id", "character varying"],
    ["items_day_data", "id", "character varying"],
    ["metadata", "emote_id", "character varying"],
    ["metadata", "id", "character varying"],
    ["metadata", "wearable_id", "character varying"],
    ["mint", "id", "character varying"],
    ["mint", "item_id", "character varying"],
    ["mint", "nft_id", "character varying"],
    ["nft", "active_order_id", "character varying"],
    ["nft", "collection_id", "character varying"],
    ["nft", "ens_id", "character varying"],
    ["nft", "estate_id", "character varying"],
    ["nft", "id", "character varying"],
    ["nft", "item_id", "character varying"],
    ["nft", "metadata_id", "character varying"],
    ["nft", "owner_id", "character varying"],
    ["nft", "parcel_id", "character varying"],
    ["nft", "search_parcel_estate_id", "text"],
    ["nft", "wearable_id", "character varying"],
    ["order", "id", "character varying"],
    ["order", "item_id", "character varying"],
    ["order", "nft_id", "character varying"],
    ["parcel", "data_id", "character varying"],
    ["parcel", "estate_id", "character varying"],
    ["parcel", "id", "character varying"],
    ["parcel", "owner_id", "character varying"],
    ["rarity", "id", "character varying"],
    ["sale", "id", "character varying"],
    ["sale", "item_id", "character varying"],
    ["sale", "nft_id", "character varying"],
    ["squid_router_order", "id", "character varying"],
    ["transfer", "id", "character varying"],
    ["transfer", "nft_id", "text"],
    ["wearable", "id", "character varying"],
    ["wearable", "owner_id", "character varying"],
    ["wearable", "representation_id", "text"],
]

// One statement per table, so each table is rewritten and its indexes rebuilt once.
async function alterColumns(db, collation) {
    const byTable = new Map()
    for (const [table, column, type] of COLUMNS) {
        byTable.set(table, [...(byTable.get(table) || []), `ALTER COLUMN "${column}" TYPE ${type} COLLATE ${collation}`])
    }
    for (const [table, changes] of byTable) {
        await db.query(`ALTER TABLE "${table}" ${changes.join(", ")}`)
    }
}

module.exports = class CollateIds1796500000000 {
    name = 'CollateIds1796500000000'

    async up(db) {
        await alterColumns(db, '"C"')
    }

    async down(db) {
        await alterColumns(db, '"default"')
    }
}
