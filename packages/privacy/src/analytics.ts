/**
 * Anonymous, first-party analytics (ROADMAP-2 goal 162).
 *
 * Page views are counted per day, path and referring site, and that count is
 * all that is stored: no cookie is read or set, no IP address, user agent,
 * visitor id or hash of any of them is kept, and paths are normalised so ids
 * in URLs (`/users/42`, `/orders/3f2a…`) become `:id`. Because nothing
 * identifies a person, this mode needs no consent banner.
 *
 * ```ts
 * // app/api/analytics/route.ts
 * const analytics = createAnonymousAnalytics({ store: sqlAnalyticsStore(db) });
 * export const POST = (req: Request) => analytics.collect(req);
 *
 * // in the browser
 * trackPageview('/api/analytics');
 * ```
 */

import { sql, type SqlQuery } from 'pledgestack-shared';

export interface AnalyticsKey {
  /** UTC day, `YYYY-MM-DD`. */
  day: string;
  /** Normalised path. */
  path: string;
  /** Referring host (another site), or `''` for direct / same-site visits. */
  referrer: string;
}

export interface AnalyticsCount extends AnalyticsKey {
  views: number;
}

/** Counts only: the store never sees anything but the key. */
export interface AnalyticsStore {
  increment(key: AnalyticsKey): Promise<void>;
  /** Counts for days in `[from, to]` (inclusive, `YYYY-MM-DD`). */
  counts(range?: { from?: string; to?: string }): Promise<AnalyticsCount[]>;
}

export function memoryAnalyticsStore(): AnalyticsStore & { readonly rows: Map<string, AnalyticsCount> } {
  const rows = new Map<string, AnalyticsCount>();
  return {
    rows,
    async increment(k) {
      const id = JSON.stringify([k.day, k.path, k.referrer]);
      const row = rows.get(id);
      if (row) row.views += 1;
      else rows.set(id, { ...k, views: 1 });
    },
    async counts(range = {}) {
      return [...rows.values()].filter((r) => (!range.from || r.day >= range.from) && (!range.to || r.day <= range.to)).map((r) => ({ ...r }));
    },
  };
}

/** The part of a database adapter the SQL store needs (`@pledgestack/kit`'s `Database` fits). */
export interface AnalyticsDatabase {
  query<T = Record<string, unknown>>(q: SqlQuery): Promise<T[]>;
  execute(q: SqlQuery): Promise<{ rowsAffected: number }>;
}

/** DDL for the SQL store (SQLite and Postgres). */
export function analyticsTableSql(table = 'analytics_counts'): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error(`invalid table name ${JSON.stringify(table)}`);
  return `CREATE TABLE IF NOT EXISTS ${table} (
  day TEXT NOT NULL,
  path TEXT NOT NULL,
  referrer TEXT NOT NULL,
  views INTEGER NOT NULL,
  PRIMARY KEY (day, path, referrer)
)`;
}

export function sqlAnalyticsStore(db: AnalyticsDatabase, options: { table?: string } = {}): AnalyticsStore {
  const table = sql.identifier(options.table ?? 'analytics_counts');
  return {
    async increment(k) {
      await db.execute(sql`INSERT INTO ${table} (day, path, referrer, views) VALUES (${k.day}, ${k.path}, ${k.referrer}, 1) ON CONFLICT (day, path, referrer) DO UPDATE SET views = ${table}.views + 1`);
    },
    async counts(range = {}) {
      const rows = await db.query<AnalyticsCount>(sql`SELECT day, path, referrer, views FROM ${table} WHERE day >= ${range.from ?? '0000-00-00'} AND day <= ${range.to ?? '9999-99-99'} ORDER BY day, path, referrer`);
      return rows.map((r) => ({ ...r, views: Number(r.views) }));
    },
  };
}

export interface AnonymousAnalyticsOptions {
  store: AnalyticsStore;
  now?: () => number;
  /** Longest path kept (default 200); longer paths are cut. */
  maxPathLength?: number;
  /** Paths that are counted (default: every path). */
  include?: (path: string) => boolean;
  /** Drop requests from user agents that look like bots (default true). The user agent is only looked at, never stored. */
  ignoreBots?: boolean;
}

const BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|preview|curl|wget|python-requests/i;
const ID_SEGMENT = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i;
/** A long token-like segment (letters and digits, not a `words-like-this` slug). */
function isTokenSegment(s: string): boolean {
  return /^[A-Za-z0-9_-]{20,}$/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s) && !/^[a-z]+(?:-[a-z0-9]+)*$/.test(s);
}

/** Path without query, fragment or ids: `/orders/42?tab=1` → `/orders/:id`. */
export function normalizeAnalyticsPath(raw: string, maxLength = 200): string | null {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//')) return null;
  const path = raw.split(/[?#]/)[0];
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  // eslint-disable-next-line no-control-regex -- reject control characters
  if (/[\u0000-\u001f\u007f]/.test(decoded)) return null;
  const segments = path.split('/').map((s) => (s && (ID_SEGMENT.test(s) || isTokenSegment(s)) ? ':id' : s));
  // An email address in a path is personal data, not a page.
  const out = segments.map((s) => (/@/.test(safeDecode(s)) ? ':id' : s)).join('/');
  return out.slice(0, maxLength) || '/';
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Referring host when it is another site; `''` otherwise. Never the full URL. */
export function analyticsReferrer(referrer: unknown, ownHost?: string): string {
  if (typeof referrer !== 'string' || !referrer) return '';
  try {
    const u = new URL(referrer);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    const host = u.hostname.toLowerCase();
    if (ownHost && host === ownHost.toLowerCase().split(':')[0]) return '';
    return host.slice(0, 253);
  } catch {
    return '';
  }
}

export type AnonymousAnalytics = ReturnType<typeof createAnonymousAnalytics>;

export function createAnonymousAnalytics(options: AnonymousAnalyticsOptions) {
  const now = options.now ?? Date.now;
  const day = () => new Date(now()).toISOString().slice(0, 10);

  async function record(input: { path: string; referrer?: string; ownHost?: string }): Promise<boolean> {
    const path = normalizeAnalyticsPath(input.path, options.maxPathLength ?? 200);
    if (!path || (options.include && !options.include(path))) return false;
    await options.store.increment({ day: day(), path, referrer: analyticsReferrer(input.referrer, input.ownHost) });
    return true;
  }

  return {
    record,
    /**
     * Handles a beacon: `POST` with `{"p": path, "r": referrer}` as JSON or
     * text (what `navigator.sendBeacon` sends). Always answers 204 with no
     * cookie, so a client cannot tell whether a view was counted.
     */
    async collect(request: Request): Promise<Response> {
      const done = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
      if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
      if ((options.ignoreBots ?? true) && BOT_UA.test(request.headers.get('user-agent') ?? '')) return done();
      const text = await request.text();
      if (text.length > 2048) return done();
      let body: { p?: unknown; r?: unknown };
      try {
        body = JSON.parse(text) as { p?: unknown; r?: unknown };
      } catch {
        return done();
      }
      if (!body || typeof body.p !== 'string') return done();
      await record({ path: body.p, referrer: typeof body.r === 'string' ? body.r : undefined, ownHost: new URL(request.url).host });
      return done();
    },
    /** Aggregated counts for a day range. */
    report(range?: { from?: string; to?: string }): Promise<AnalyticsCount[]> {
      return options.store.counts(range);
    },
  };
}

/** Browser side: sends one page view (path + referrer) with `sendBeacon`. */
export function trackPageview(endpoint = '/api/analytics'): boolean {
  if (typeof navigator === 'undefined' || typeof location === 'undefined' || typeof navigator.sendBeacon !== 'function') return false;
  const referrer = typeof document !== 'undefined' ? document.referrer : '';
  return navigator.sendBeacon(endpoint, JSON.stringify({ p: location.pathname, r: referrer }));
}
