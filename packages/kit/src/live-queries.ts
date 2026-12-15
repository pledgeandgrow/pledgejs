/**
 * Live queries: when someone else's action writes a table you are looking
 * at, your cache refetches. Built on `createRealtime`, so every subscription
 * is authenticated, permission-checked and bound to the session's tenant.
 *
 * One channel per table, guarded by that table's read permission:
 *
 * ```ts
 * // server
 * export const realtime = createRealtime({
 *   authenticate, permissions,
 *   channels: liveChannels({ orders: 'orders.read', customers: 'customers.read' }),
 * });
 * export const live = liveQueries(realtime);
 * export const rename = action({ name: 'orders.rename', input, live }, handler);
 *
 * // client, once
 * connectLiveQueries(queryClient, connectRealtime('/ws/live'));
 * ```
 *
 * What travels is a list of tags (`orders`, `orders:<id>`), never row data:
 * the browser refetches through the query, with its permission check and
 * field stripping. A table with no channel is never announced.
 *
 * Isomorphic (no Node APIs).
 */

import type { QueryClient } from './query-cache';
import type { RealtimeChannel, RealtimeConnection } from './realtime';
import type { TenantScope } from './tenancy';

export const LIVE_CHANNEL_PREFIX = 'data:';
/** Most tags in one announcement; more than this announces the whole table. */
export const MAX_LIVE_TAGS = 200;

/** The channel that announces writes to `table`. */
export function liveChannel(table: string): string {
  return `${LIVE_CHANNEL_PREFIX}${table}`;
}

/** The table a tag belongs to: `orders:5` → `orders`. */
export function tagTable(tag: string): string {
  const i = tag.indexOf(':');
  return i < 0 ? tag : tag.slice(0, i);
}

/**
 * Channels for `createRealtime`: one per table, each needing the permission
 * that lets a user read that table (`null`: any signed-in user of the tenant).
 */
export function liveChannels<P extends string, const T extends string>(tables: Record<T, P | null>): Record<`data:${T}`, RealtimeChannel<P>> {
  const out: Record<string, RealtimeChannel<P>> = {};
  for (const [table, permission] of Object.entries(tables) as Array<[T, P | null]>) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error(`liveChannels: invalid table name ${JSON.stringify(table)}`);
    out[liveChannel(table)] = permission ? { permission } : {};
  }
  return out as Record<`data:${T}`, RealtimeChannel<P>>;
}

/** One announcement on a table's channel. */
export interface LiveWrite {
  /** Id of the action run that wrote; the same id is in that action's result. */
  id: string;
  tags: string[];
}

export interface LiveQueries {
  /**
   * Announces written tags to the tenant's subscribers, one message per
   * table. Returns how many sockets were reached. Never throws.
   */
  publish(scope: TenantScope | null | undefined, tags: readonly string[], id?: string): number;
}

interface Publisher {
  publish(scope: TenantScope | null, channel: never, data: unknown): number;
}

export function newWriteId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function liveQueries(realtime: Publisher): LiveQueries {
  const send = realtime.publish.bind(realtime) as (scope: TenantScope | null, channel: string, data: unknown) => number;
  return {
    publish(scope, tags, id = newWriteId()) {
      const byTable = new Map<string, string[]>();
      for (const tag of tags) {
        const table = tagTable(tag);
        let list = byTable.get(table);
        if (!list) byTable.set(table, (list = []));
        list.push(tag);
      }
      let reached = 0;
      for (const [table, list] of byTable) {
        const message: LiveWrite = { id, tags: list.length > MAX_LIVE_TAGS ? [table, `${table}:*`] : list };
        try {
          reached += send(scope ?? null, liveChannel(table), message);
        } catch {
          /* an announcement must never fail the write that caused it */
        }
      }
      return reached;
    },
  };
}

export interface ConnectLiveOptions {
  /**
   * Tables to follow. Default: every table the cache holds data from, added
   * as queries arrive. Tables without a channel, or that the user may not
   * read, are refused by the server and skipped.
   */
  tables?: readonly string[];
  /** Called for each refusal (`forbidden`, `unknown_channel`, `too_many`, `closed`). */
  onRefused?: (table: string, code: string) => void;
}

function parseLiveWrite(table: string, data: unknown): LiveWrite | null {
  const d = data as { id?: unknown; tags?: unknown } | null;
  if (!d || typeof d !== 'object' || typeof d.id !== 'string' || !Array.isArray(d.tags) || d.tags.length > MAX_LIVE_TAGS) return null;
  const tags: string[] = [];
  for (const t of d.tags) {
    // A table's channel can only invalidate that table.
    if (typeof t !== 'string' || (t !== table && !t.startsWith(`${table}:`))) return null;
    tags.push(t);
  }
  return { id: d.id, tags };
}

/**
 * Feeds announcements into the cache. Returns a function that stops it.
 */
export function connectLiveQueries(client: QueryClient, conn: Pick<RealtimeConnection, 'subscribe'>, options: ConnectLiveOptions = {}): () => void {
  const subs = new Map<string, () => void>();
  const refused = new Set<string>();
  let stopped = false;
  const follow = (table: string) => {
    if (stopped || subs.has(table) || refused.has(table) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) return;
    subs.set(table, conn.subscribe(
      liveChannel(table),
      (data) => {
        const write = parseLiveWrite(table, data);
        if (write) client.applyLiveWrite(write);
      },
      (code) => {
        refused.add(table);
        subs.get(table)?.();
        subs.delete(table);
        options.onRefused?.(table, code);
      },
    ));
  };
  let stopTags: (() => void) | undefined;
  if (options.tables) for (const t of options.tables) follow(t);
  else {
    for (const tag of client.allTags()) follow(tagTable(tag));
    stopTags = client.subscribeTags((tags) => { for (const tag of tags) follow(tagTable(tag)); });
  }
  return () => {
    stopped = true;
    stopTags?.();
    for (const stop of subs.values()) stop();
    subs.clear();
  };
}
