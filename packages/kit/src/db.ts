/**
 * Data layer (ROADMAP goal 78): Postgres and SQLite behind one interface,
 * parameterised queries only.
 *
 * Every query is a `SqlQuery` — `{ text, values }` with `$1…$n`
 * placeholders. There is deliberately no API that takes a bare SQL string
 * with values interpolated by the caller; `exec(script)` exists for
 * migrations only and takes no values.
 *
 * NOTE: `SqlQuery` is the minimal internal shape; the secure-core `sql`
 * tagged template (ROADMAP goal 36) produces the same `{ text, values }`
 * and should replace hand-built objects when it lands.
 *
 * Drivers are optional and never installed by this package: pass a `pg`
 * Pool/Client to `postgresAdapter`, or a `node:sqlite` `DatabaseSync` /
 * `better-sqlite3` handle to `sqliteAdapter` (`openSqlite()` loads one).
 */

import type { SqlDialect } from './schema';

export interface SqlQuery {
  readonly text: string;
  readonly values: readonly unknown[];
}

export interface Database {
  readonly dialect: SqlDialect;
  query<T = Record<string, unknown>>(q: SqlQuery): Promise<T[]>;
  execute(q: SqlQuery): Promise<{ rowsAffected: number }>;
  /** Runs a multi-statement script with no parameters (migrations only). */
  exec(script: string): Promise<void>;
  transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export class SqlQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SqlQueryError';
  }
}

function assertQuery(q: SqlQuery): void {
  if (!q || typeof q.text !== 'string' || !Array.isArray(q.values)) {
    throw new SqlQueryError('expected a parameterised query { text, values }');
  }
  // Every $n must have a value and every value a $n: a mismatch usually
  // means someone concatenated input into `text`.
  const used = new Set<number>();
  forEachPlaceholder(q.text, (n) => used.add(n));
  for (const n of used) {
    if (n < 1 || n > q.values.length) throw new SqlQueryError(`placeholder $${n} has no value`);
  }
  if (used.size !== q.values.length) throw new SqlQueryError(`query has ${q.values.length} values but ${used.size} placeholders`);
}

/** Calls `fn(n)` for each `$n` outside quoted strings/identifiers. */
function forEachPlaceholder(text: string, fn: (n: number, start: number, end: number) => void): void {
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      const close = text.indexOf(ch, i + 1);
      i = close < 0 ? text.length : close + 1;
      continue;
    }
    if (ch === '$' && /\d/.test(text[i + 1] ?? '')) {
      let j = i + 1;
      while (/\d/.test(text[j] ?? '')) j++;
      fn(Number(text.slice(i + 1, j)), i, j);
      i = j;
      continue;
    }
    i++;
  }
}

/** Rewrites `$n` placeholders to SQLite's numbered `?n` form. */
export function toSqlitePlaceholders(text: string): string {
  let out = '';
  let last = 0;
  forEachPlaceholder(text, (n, start, end) => {
    out += `${text.slice(last, start)}?${n}`;
    last = end;
  });
  return out + text.slice(last);
}

// ── Postgres ────────────────────────────────────────────────────────────────

export interface PgQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount?: number | null }>;
}
export interface PgPoolLike extends PgQueryable {
  connect(): Promise<PgQueryable & { release(): void }>;
  end?(): Promise<void>;
}

export function postgresAdapter(client: PgQueryable | PgPoolLike): Database {
  const make = (c: PgQueryable, inTx: boolean): Database => ({
    dialect: 'postgres',
    async query<T>(q: SqlQuery) {
      assertQuery(q);
      return (await c.query(q.text, [...q.values])).rows as T[];
    },
    async execute(q) {
      assertQuery(q);
      return { rowsAffected: (await c.query(q.text, [...q.values])).rowCount ?? 0 };
    },
    async exec(script) {
      await c.query(script);
    },
    async transaction(fn) {
      if (inTx) return fn(make(c, true));
      const pool = c as PgPoolLike;
      const conn = typeof pool.connect === 'function' ? await pool.connect() : null;
      const tc = conn ?? c;
      await tc.query('BEGIN');
      try {
        const out = await fn(make(tc, true));
        await tc.query('COMMIT');
        return out;
      } catch (e) {
        await tc.query('ROLLBACK');
        throw e;
      } finally {
        conn?.release();
      }
    },
    async close() {
      if (!inTx) await (c as PgPoolLike).end?.();
    },
  });
  return make(client, false);
}

/** Opens a `pg` Pool (optional dependency, loaded on demand). */
export async function openPostgres(connectionString: string): Promise<Database> {
  const pg = (await import('pg')) as unknown as { default?: { Pool: new (o: object) => PgPoolLike }; Pool?: new (o: object) => PgPoolLike };
  const Pool = pg.Pool ?? pg.default?.Pool;
  if (!Pool) throw new Error('openPostgres: the "pg" package is not installed');
  return postgresAdapter(new Pool({ connectionString }));
}

// ── SQLite ──────────────────────────────────────────────────────────────────

export interface SqliteStatementLike {
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint };
}
export interface SqliteLike {
  prepare(sql: string): SqliteStatementLike;
  exec(sql: string): void;
  close?(): void;
}

function sqliteValue(v: unknown): unknown {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (v === undefined) return null;
  return v;
}

export function sqliteAdapter(handle: SqliteLike): Database {
  // A single connection: serialize transactions so two concurrent async
  // callers can't interleave statements inside one BEGIN…COMMIT.
  let chain: Promise<unknown> = Promise.resolve();
  const make = (inTx: boolean): Database => ({
    dialect: 'sqlite',
    async query<T>(q: SqlQuery) {
      assertQuery(q);
      return handle.prepare(toSqlitePlaceholders(q.text)).all(...q.values.map(sqliteValue)) as T[];
    },
    async execute(q) {
      assertQuery(q);
      return { rowsAffected: Number(handle.prepare(toSqlitePlaceholders(q.text)).run(...q.values.map(sqliteValue)).changes) };
    },
    async exec(script) {
      handle.exec(script);
    },
    async transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T> {
      if (inTx) return fn(make(true));
      const run = async () => {
        handle.exec('BEGIN IMMEDIATE');
        try {
          const out = await fn(make(true));
          handle.exec('COMMIT');
          return out;
        } catch (e) {
          handle.exec('ROLLBACK');
          throw e;
        }
      };
      const p = chain.then(run, run);
      chain = p.catch(() => undefined);
      return p;
    },
    async close() {
      if (!inTx) handle.close?.();
    },
  });
  return make(false);
}

/**
 * Opens a SQLite database with Node's built-in `node:sqlite` (Node ≥ 22.5),
 * falling back to the optional `better-sqlite3` package.
 */
export async function openSqlite(path = ':memory:'): Promise<Database> {
  try {
    const mod = (await import('node:sqlite')) as unknown as { DatabaseSync: new (p: string) => SqliteLike };
    return sqliteAdapter(new mod.DatabaseSync(path));
  } catch (e) {
    if ((e as { code?: string }).code !== 'ERR_UNKNOWN_BUILTIN_MODULE' && !/sqlite/i.test(String(e))) throw e;
  }
  const bs = (await import('better-sqlite3')) as unknown as { default: new (p: string) => SqliteLike };
  return sqliteAdapter(new bs.default(path));
}
