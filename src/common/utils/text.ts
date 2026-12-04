/**
 * Lowercases the letters A to Z and nothing else, as the subgraphs' own `toLowerCase` helper does:
 * an accented or non-Latin capital (`É`, `Ø`, `Ξ`) keeps its case. Every `searchText` is built with
 * it, so a full Unicode lowercase would store a different text than the subgraph's for the same name,
 * and a `searchText_contains` filter would match different rows.
 */
export function toAsciiLowerCase(text: string): string {
  return text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

/**
 * The value the subgraph stores for an optional text field: graph-node's generated setter unsets the
 * field on any falsy value, so an empty string is stored as null.
 */
export function optionalText(text: string | null | undefined): string | null {
  return text ? text : null;
}
