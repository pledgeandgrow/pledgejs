/**
 * Cache tags derived from the schema. Isomorphic (no Node APIs).
 *
 * A query that lists a table depends on `orders`; one that reads a single
 * row depends on `orders:<id>`. A write to row 7 invalidates `orders` and
 * `orders:7`, so every list refetches and the detail view of row 5 does not.
 * A write whose rows are unknown (raw SQL) invalidates `orders` and
 * `orders:*`, which matches every row tag of that table.
 */

/** Tag for "any row of this table" — what a list depends on. */
export function tableTag(table: string): string {
  return table;
}

/** Tag for one row. */
export function rowTag(table: string, id: string | number): string {
  return `${table}:${id}`;
}

/** Tag that, when invalidated, matches every row tag of the table. */
export function allRowsTag(table: string): string {
  return `${table}:*`;
}

/** Whether invalidating `invalidated` reaches a query carrying `tag`. */
export function tagMatches(invalidated: string, tag: string): boolean {
  if (invalidated === tag) return true;
  return invalidated.endsWith(':*') && tag.startsWith(invalidated.slice(0, -1));
}

/** Union of tag lists, first occurrence order, no duplicates. */
export function mergeTags(...lists: ReadonlyArray<readonly string[] | undefined>): string[] {
  const out = new Set<string>();
  for (const l of lists) for (const t of l ?? []) out.add(t);
  return [...out];
}
