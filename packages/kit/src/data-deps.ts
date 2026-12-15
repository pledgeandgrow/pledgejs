/**
 * Records which tables and rows a piece of server code read and wrote, so
 * nobody has to write cache keys or invalidation lists by hand.
 *
 * `createRepository` reports every `list` / `get` / `create` / `update` /
 * `remove` here. `defineQuery` runs its handler inside `trackData` and
 * returns the reads as the query's cache tags; `action` does the same and
 * returns the writes as `revalidate`. The client cache then refetches
 * exactly the queries that read what an action wrote.
 *
 * Code that bypasses repositories has two options: wrap the database in
 * `trackedDatabase(db)` (table-level, parsed from the SQL text), or call
 * `recordRead` / `recordWrite` itself.
 *
 * Server only (uses `node:async_hooks`).
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Database } from './db';
import type { SqlQuery } from 'pledgestack-shared';
import { allRowsTag, rowTag, tableTag } from './data-tags';

interface Tracker {
  reads: Set<string>;
  writes: Set<string>;
  parent?: Tracker;
}

const storage = new AsyncLocalStorage<Tracker>();

export interface TrackedData<T> {
  result: T;
  /** Tags of everything read: `orders` for a list, `orders:<id>` for one row. */
  reads: string[];
  /** Tags of everything written: the table plus `orders:<id>` or `orders:*`. */
  writes: string[];
}

/**
 * Runs `fn` and reports what it read and wrote. Nested calls also report to
 * the enclosing one, so an action that calls a query still sees its reads.
 * A rejection propagates unchanged.
 */
export async function trackData<T>(fn: () => Promise<T> | T): Promise<TrackedData<T>> {
  const tracker: Tracker = { reads: new Set(), writes: new Set(), parent: storage.getStore() };
  const result = await storage.run(tracker, async () => fn());
  return { result, reads: [...tracker.reads], writes: [...tracker.writes] };
}

/** Whether a `trackData` call is active (repositories skip nothing either way). */
export function isTrackingData(): boolean {
  return storage.getStore() !== undefined;
}

function add(kind: 'reads' | 'writes', tag: string): void {
  for (let t = storage.getStore(); t; t = t.parent) t[kind].add(tag);
}

/** A read of one row (`id` given) or of an unknown set of rows (a list, a search, a count). */
export function recordRead(table: string, id?: string | number): void {
  add('reads', id === undefined ? tableTag(table) : rowTag(table, id));
}

/** A write to one row (`id` given) or to an unknown set of rows. */
export function recordWrite(table: string, id?: string | number): void {
  add('writes', tableTag(table));
  add('writes', id === undefined ? allRowsTag(table) : rowTag(table, id));
}

const IDENT = String.raw`(?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?([A-Za-z_][A-Za-z0-9_]*)"?`;
const WRITE_RE = new RegExp(String.raw`\b(?:INSERT\s+INTO|DELETE\s+FROM|(?<!\bFOR\s+)UPDATE(?!\s+SET\b))\s+(?:ONLY\s+)?${IDENT}`, 'gi');
const READ_RE = new RegExp(String.raw`\b(?:FROM|JOIN)\s+(?:ONLY\s+)?${IDENT}`, 'gi');

/**
 * Tables a statement reads and writes, from its text. Best effort: it
 * understands `FROM` / `JOIN` / `INSERT INTO` / `UPDATE` / `DELETE FROM`
 * with plain or quoted names. It cannot see through views, functions or
 * triggers, and a CTE name is reported as if it were a table (a harmless
 * extra tag).
 */
export function sqlTables(text: string): { reads: string[]; writes: string[] } {
  const bare = text.replace(/'(?:[^']|'')*'/g, "''").replace(/--[^\n]*/g, ' ');
  const writes = new Set<string>();
  const reads = new Set<string>();
  for (const m of bare.matchAll(WRITE_RE)) writes.add(m[1]);
  for (const m of bare.matchAll(READ_RE)) if (!/^(?:SELECT|LATERAL|UNNEST)$/i.test(m[1])) reads.add(m[1]);
  return { reads: [...reads], writes: [...writes] };
}

function recordSql(q: SqlQuery): void {
  if (!storage.getStore() || typeof q?.text !== 'string') return;
  const { reads, writes } = sqlTables(q.text);
  for (const t of writes) recordWrite(t);
  for (const t of reads) if (!writes.includes(t)) recordRead(t);
}

/**
 * Wraps a database so raw `sql` statements are tracked too, at table level:
 * a write invalidates every query that read that table.
 */
export function trackedDatabase(db: Database): Database {
  const wrap = (inner: Database): Database => ({
    dialect: inner.dialect,
    query: (q) => {
      recordSql(q);
      return inner.query(q);
    },
    execute: (q) => {
      recordSql(q);
      return inner.execute(q);
    },
    exec: (script) => inner.exec(script),
    transaction: (fn) => inner.transaction((tx) => fn(wrap(tx))),
    close: () => inner.close(),
  });
  return wrap(db);
}
