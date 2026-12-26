/**
 * Data layer (ROADMAP goal 78): Postgres and SQLite behind one interface,
 * parameterised queries only.
 *
 * Every query is a `SqlQuery` — `{ text, values }` with `$1…$n`
 * placeholders. There is deliberately no API that takes a bare SQL string
 * with values interpolated by the caller; `exec(script)` exists for
 * migrations only and takes no values.
 *
 * `SqlQuery` is the branded value produced by the `sql` tagged template
 * (pledgestack-shared, ROADMAP goal 36): a hand-built `{ text, values }` or a
 * string is a type error and is rejected at run time.
 *
 * Drivers are optional and never installed by this package: pass a `pg`
 * Pool/Client to `postgresAdapter`, or a `node:sqlite` `DatabaseSync` /
 * `better-sqlite3` handle to `sqliteAdapter` (`openSqlite()` loads one).
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { dirname } from 'node:path';
import type { SqlDialect } from './schema';
import { acrossTenants, assertTenantQuery, isAcrossTenants, isSqlQuery, sql, TenantQueryError, traceSpan, type SqlQuery } from 'pledgestack-shared';
import { currentTenants, rowSecurityTables } from 'pledgestack-shared/tenant';
import { ensureFolder, withWriteAccess } from './write-access';

export { acrossTenants, sql, TenantQueryError, type SqlQuery };

export interface Database {
  readonly dialect: SqlDialect;
  query<T = Record<string, unknown>>(q: SqlQuery): Promise<T[]>;
  execute(q: SqlQuery): Promise<{ rowsAffected: number }>;
  /** Runs a multi-statement script with no parameters (migrations only). */
  exec(script: string): Promise<void>;
  /**
   * Runs `fn` in a transaction: committed when it resolves, rolled back when
   * it throws. `tx.transaction()` is a savepoint: a failure the caller catches
   * undoes only the inner part. Inside, use `tx`: on SQLite `db` joins the
   * transaction too, on Postgres it is another connection. `tx` ends with the
   * transaction.
   */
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
  if (!isSqlQuery(q)) {
    throw new SqlQueryError('expected a query built with sql`...` (strings and hand-built { text, values } are refused)');
  }
  // Every $n must have a value and every value a $n: a mismatch usually
  // means someone concatenated input into `text`.
  const used = new Set<number>();
  forEachPlaceholder(q.text, (n) => used.add(n));
  for (const n of used) {
    if (n < 1 || n > q.values.length) throw new SqlQueryError(`placeholder $${n} has no value`);
  }
  if (used.size !== q.values.length) throw new SqlQueryError(`query has ${q.values.length} values but ${used.size} placeholders`);
  // A table with a `tenantColumn` is only reached through a tenant (ROADMAP-5 goal 528).
  assertTenantQuery(q);
}

/**
 * ROADMAP-2 goal 183: each query is a CLIENT span carrying the statement
 * text with its `$n` placeholders — never the bound values, which is where
 * personal data lives.
 */
function dbSpan<T>(system: SqlDialect, op: 'query' | 'execute', q: SqlQuery, fn: () => Promise<T>): Promise<T> {
  const verb = /^\s*([a-z]+)/i.exec(q.text)?.[1]?.toUpperCase() ?? op.toUpperCase();
  return traceSpan(`db ${verb}`, { 'db.system': system === 'postgres' ? 'postgresql' : 'sqlite', 'db.operation': verb, 'db.statement': q.text.slice(0, 2000) }, () => timed(q, fn));
}

/** Milliseconds from which a query is reported as slow; 0 turns the report off. */
function slowQueryMs(): number {
  const raw = process.env.PLEDGE_SLOW_QUERY_MS;
  const ms = Number(raw);
  return raw === undefined || raw === '' || !Number.isFinite(ms) ? 1000 : Math.max(0, ms);
}

/** Reports a slow query by its text: the bound values may be personal data. */
async function timed<T>(q: SqlQuery, fn: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    const ms = performance.now() - start;
    const limit = slowQueryMs();
    if (limit > 0 && ms >= limit) console.warn(`[pledgestack] slow query (${Math.round(ms)} ms): ${q.text.replace(/\s+/g, ' ').trim().slice(0, 500)}`);
  }
}

/** One open transaction or savepoint. */
interface Scope {
  open: boolean;
  /** The transaction itself; a savepoint points at the one it is in. */
  readonly root: Scope;
  /** What the code that opened it was running in, on any connection of the adapter. */
  readonly outer: Scope | undefined;
  /** On the root: what `pledge.tenant` was last set to in this transaction. */
  tenant?: string;
  /** The savepoints directly inside, one after the other: they form a stack. */
  queue: Promise<unknown>;
  committed: Array<() => void>;
}

/**
 * The transactions of one adapter. Every nested transaction goes inside the
 * innermost one the calling code runs in, whichever `tx` it was called on:
 * queued behind that one instead, it would wait for itself.
 */
class Transactions {
  readonly #current = new AsyncLocalStorage<Scope>();
  #names = 0;

  /** The innermost open scope of the calling code, in the transaction `root` when given. */
  innermost(root?: Scope): Scope | undefined {
    for (let s = this.#current.getStore(); s; s = s.outer) if (s.open && (!root || s.root === root)) return s;
    return root?.open ? root : undefined;
  }

  /** Runs `fn` between `begin` and `commit`, or `rollback`. */
  async run<T>(fn: (scope: Scope) => Promise<T>, steps: { begin(): Promise<unknown>; commit(): Promise<unknown>; rollback(): Promise<unknown> }, parent?: Scope): Promise<T> {
    await steps.begin();
    const scope = { open: true, outer: this.#current.getStore() ?? parent, queue: Promise.resolve(), committed: [] } as unknown as { -readonly [K in keyof Scope]: Scope[K] };
    scope.root = parent?.root ?? scope;
    try {
      const out = await this.#current.run(scope, () => fn(scope));
      await this.#settle(scope);
      scope.open = false;
      await steps.commit();
      if (parent) parent.committed.push(...scope.committed);
      else for (const done of scope.committed) done();
      return out;
    } catch (e) {
      // Savepoints that wait for their turn are refused; one that runs ends first,
      // or its statements would land after the rollback.
      scope.open = false;
      await this.#settle(scope);
      await steps.rollback();
      throw e;
    }
  }

  /** A savepoint in `parent`. */
  nested<T>(parent: Scope, exec: (text: string) => Promise<unknown>, fn: (scope: Scope) => Promise<T>): Promise<T> {
    const run = () => {
      if (!parent.open) throw new Error('the transaction around this one has ended');
      const name = `pledge_sp_${++this.#names}`;
      return this.run(fn, {
        begin: () => exec(`SAVEPOINT ${name}`),
        commit: () => exec(`RELEASE SAVEPOINT ${name}`),
        // The error of `fn` is the one that matters.
        rollback: () => exec(`ROLLBACK TO SAVEPOINT ${name}`).then(() => exec(`RELEASE SAVEPOINT ${name}`)).catch(() => undefined),
      }, parent);
    };
    const p = parent.queue.then(run);
    parent.queue = p.catch(() => undefined);
    return p;
  }

  async #settle(scope: Scope): Promise<void> {
    for (let seen: unknown; seen !== scope.queue;) {
      seen = scope.queue;
      await scope.queue;
    }
  }
}

/** A `tx` kept after its transaction would write into whatever its connection does next. */
function assertOpen(scope: Scope | undefined): void {
  if (scope && !scope.open) throw new Error('this transaction has ended: use `db`, or await everything inside the transaction');
}

const OPEN_SCOPE = Symbol('pledgestack.openTransaction');
const FOR_TENANT = Symbol('pledgestack.forTenant');
/** What the adapters return: a `Database` that knows its transaction. */
type ScopedDatabase = Database & { [OPEN_SCOPE](): Scope | undefined; [FOR_TENANT]?(tenantId: string): Database };

/**
 * @internal The transaction a statement on `db` would run in now, or undefined.
 * Code inside one must not wait for work outside it: on SQLite that work waits
 * for the transaction.
 */
export function openTransaction(db: Database): { readonly root: object; onCommit(fn: () => void): void } | undefined {
  const scope = (db as Partial<ScopedDatabase>)[OPEN_SCOPE]?.();
  return scope && { root: scope.root, onCommit: (fn) => { scope.committed.push(fn); } };
}

// ── Row-level security (ROADMAP-4 goal 339, see ./row-security.ts) ──────────

/** @internal `db` with every statement run for `tenantId`, where the database can enforce it. */
export function forTenantId(db: Database, tenantId: string): Database {
  return (db as Partial<ScopedDatabase>)[FOR_TENANT]?.(tenantId) ?? db;
}

/**
 * What `pledge.tenant` has to be for `q`: a tenant, `*` for all of them, or
 * undefined when no table of the query is under row-level security.
 */
function tenantSetting(q: SqlQuery, bound: string | undefined): string | undefined {
  const secured = rowSecurityTables();
  if (secured.size === 0) return undefined;
  const text = q.text.toLowerCase();
  const named = [...secured].filter((t) => text.includes(t));
  if (named.length === 0) return undefined;
  if (isAcrossTenants(q)) return '*';
  if (bound !== undefined) return bound;
  const ids = currentTenants();
  if (ids.length === 1) return ids[0];
  // The name may be a column's: such a query runs, and the policy hides what it must.
  const table = named.find((t) => new RegExp(`\\b(?:from|join|into|update|only)\\s+(?:[\\w"]+\\s*\\.\\s*)?"?${t}(?!\\w)`).test(text));
  if (table === undefined) return undefined;
  throw new TenantQueryError(`"${table}" has row-level security, and ${ids.length ? `this request works for ${ids.length} tenants` : 'nothing here says which tenant this is for'}. Say it with forTenant(db, scope).query(…), or with runAsTenant(scope, …) around the work.`);
}

/** @internal Creates tables on first use: once per process, again after a failure or a rollback. */
export function createOnce(db: Database, script: string | (() => Promise<void>)): () => Promise<void> {
  const create = typeof script === 'string' ? () => db.exec(script) : script;
  let done = false;
  let running: Promise<void> | undefined;
  return async () => {
    if (done) return;
    const tx = openTransaction(db);
    if (!tx) return (running ??= create().then(() => { done = true; }).finally(() => { running = undefined; }));
    await create();
    tx.onCommit(() => { done = true; });
  };
}

/** Calls `fn(n)` for each `$n` outside quoted strings, identifiers and comments. */
function forEachPlaceholder(text: string, fn: (n: number, start: number, end: number) => void): void {
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      const close = text.indexOf(ch, i + 1);
      i = close < 0 ? text.length : close + 1;
      continue;
    }
    // An apostrophe in a comment does not open a string.
    if ((ch === '-' && text[i + 1] === '-') || (ch === '/' && text[i + 1] === '*')) {
      const end = ch === '-' ? '\n' : '*/';
      const close = text.indexOf(end, i + 2);
      i = close < 0 ? text.length : close + end.length;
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

/**
 * @internal Turns builder text with `$1..$n` placeholders (identifiers
 * already quoted by the caller, never user input) into a branded query by
 * splitting it back into template strings for `sql`.
 */
export function fromPlaceholders(text: string, values: readonly unknown[]): SqlQuery {
  const strings: string[] = [];
  const ordered: unknown[] = [];
  let last = 0;
  forEachPlaceholder(text, (n, start, end) => {
    if (n !== ordered.length + 1) throw new SqlQueryError('placeholders must be numbered in order');
    strings.push(text.slice(last, start));
    ordered.push(values[n - 1]);
    last = end;
  });
  strings.push(text.slice(last));
  if (ordered.length !== values.length) throw new SqlQueryError(`query has ${values.length} values but ${ordered.length} placeholders`);
  return sql(Object.assign(strings, { raw: strings }) as unknown as TemplateStringsArray, ...ordered);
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
  /** `release(err)` (as in `pg`) destroys a connection that may be broken instead of pooling it. */
  connect(): Promise<PgQueryable & { release(err?: Error | boolean): void }>;
  end?(): Promise<void>;
}

/** `scriptTimeoutMs`: for `exec` (migrations), where the driver's own query timeout would be too short. */
export function postgresAdapter(client: PgQueryable | PgPoolLike, options: { scriptTimeoutMs?: number; /** @internal */ onFirstTenant?: () => Promise<void> } = {}): Database {
  // `pg` emits 'error' when an idle connection drops (a restarted database).
  // Without a listener Node ends the process; the pool replaces the connection.
  const events = client as { on?: (event: 'error', fn: (err: Error) => void) => unknown; listenerCount?: (event: string) => number };
  if (typeof events.on === 'function' && !events.listenerCount?.('error')) {
    events.on('error', (err) => console.error(`[pledgestack] lost an idle database connection: ${err.message}`));
  }
  const transactions = new Transactions();
  let checked = false;
  /** Sets the tenant for the transaction. The driver runs both in the order they are sent. */
  const inTenant = async (c: PgQueryable, root: Scope, wanted: string | undefined, q: SqlQuery) => {
    // A query that says nothing must not get what the one before it was allowed to see.
    const tenant = wanted ?? (root.tenant ? '' : undefined);
    if (tenant === undefined || root.tenant === tenant) return c.query(q.text, [...q.values]);
    root.tenant = tenant;
    const [, result] = await Promise.all([c.query("SELECT set_config('pledge.tenant', $1, true)", [tenant]), c.query(q.text, [...q.values])]);
    return result;
  };
  const begin = async <T>(c: PgQueryable, fn: (tc: PgQueryable, scope: Scope) => Promise<T>): Promise<T> => {
    const pool = c as PgPoolLike;
    const conn = typeof pool.connect === 'function' ? await pool.connect() : null;
    const tc = conn ?? c;
    // Set when ROLLBACK itself fails: the connection's state is unknown,
    // so it is destroyed rather than handed back to the pool mid-transaction.
    let broken: Error | null = null;
    const rollback = async () => {
      try {
        await tc.query('ROLLBACK');
      } catch (rollbackErr) {
        // Never let a ROLLBACK failure mask the original error.
        broken = rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr));
      }
    };
    try {
      return await transactions.run((scope) => fn(tc, scope), {
        // Inside the try so a failed BEGIN still releases the connection.
        begin: () => tc.query('BEGIN').catch(async (e: unknown) => { await rollback(); throw e; }),
        commit: () => tc.query('COMMIT'),
        rollback,
      });
    } finally {
      if (conn) {
        if (broken) conn.release(broken);
        else conn.release();
      }
    }
  };
  const make = (c: PgQueryable, own?: Scope, bound?: string): ScopedDatabase => {
    const root = own?.root;
    const run = async (q: SqlQuery) => {
      assertOpen(own);
      const tenant = tenantSetting(q, bound);
      if (root) return inTenant(c, root, tenant, q);
      if (tenant === undefined) return c.query(q.text, [...q.values]);
      if (options.onFirstTenant && !checked) {
        checked = true;
        await options.onFirstTenant();
      }
      // The setting ends with its transaction, so the connection goes back to the pool without it.
      return begin(c, (tc, scope) => inTenant(tc, scope.root, tenant, q));
    };
    return {
    dialect: 'postgres',
    [FOR_TENANT]: (id: string) => make(c, own, id),
    [OPEN_SCOPE]: () => (root ? transactions.innermost(root) : undefined),
    async query<T>(q: SqlQuery) {
      assertQuery(q);
      return dbSpan('postgres', 'query', q, async () => (await run(q)).rows as T[]);
    },
    async execute(q) {
      assertQuery(q);
      return dbSpan('postgres', 'execute', q, async () => ({ rowsAffected: (await run(q)).rowCount ?? 0 }));
    },
    async exec(script) {
      assertOpen(own);
      // `pg` takes a config object in place of the text.
      await c.query((options.scriptTimeoutMs ? { text: script, query_timeout: options.scriptTimeoutMs } : script) as string);
    },
    async transaction(fn) {
      assertOpen(own);
      if (root) {
        return transactions.nested(transactions.innermost(root) ?? root, (text) => {
          // A savepoint that is rolled back takes the setting back with it.
          if (text.startsWith('ROLLBACK')) root.tenant = undefined;
          return c.query(text);
        }, (inner) => fn(make(c, inner, bound)));
      }
      return begin(c, (tc, scope) => fn(make(tc, scope, bound)));
    },
    async close() {
      if (!root) await (c as PgPoolLike).end?.();
    },
    };
  };
  return make(client);
}

export interface PostgresOptions {
  /** Connections in the pool (default 10). */
  max?: number;
  /** Give up on a connection, or on waiting for a free one, after this long (default 5 s). */
  connectTimeoutMs?: number;
  /** Give up on a query after this long (default 30 s; 0 waits forever). Migrations have no limit. */
  queryTimeoutMs?: number;
}

/** Longest delay a Node timer takes. */
const NO_LIMIT_MS = 2 ** 31 - 1;

/**
 * Opens a `pg` Pool (optional dependency, loaded on demand). Connections and
 * queries have time limits, so requests fail instead of piling up when the
 * database stops answering.
 */
export async function openPostgres(connectionString: string, options: PostgresOptions = {}): Promise<Database> {
  const pg = (await import('pg').catch((e: unknown) => {
    throw (e as { code?: string }).code === 'ERR_MODULE_NOT_FOUND' ? new Error('openPostgres needs the "pg" package: add it to the app, e.g. npm install pg') : e;
  })) as unknown as { default?: { Pool: new (o: object) => PgPoolLike }; Pool?: new (o: object) => PgPoolLike };
  const Pool = pg.Pool ?? pg.default?.Pool;
  if (!Pool) throw new Error('openPostgres: the "pg" package is not installed');
  const queryTimeoutMs = options.queryTimeoutMs ?? 30_000;
  const db: Database = postgresAdapter(new Pool({
    connectionString,
    max: options.max ?? 10,
    connectionTimeoutMillis: options.connectTimeoutMs ?? 5000,
    ...(queryTimeoutMs > 0 ? { query_timeout: queryTimeoutMs } : {}),
  }), {
    scriptTimeoutMs: NO_LIMIT_MS,
    // Policies that a superuser skips look exactly like policies that work.
    onFirstTenant: async () => {
      const { assertRowSecurity } = await import('./row-security');
      await assertRowSecurity(db).catch((e: unknown) => console.warn(`[pledgestack] ${e instanceof Error ? e.message : String(e)}`));
    },
  });
  return db;
}

/** True when the database answers: `addReadinessCheck('database', () => pingDatabase(db))`. */
export async function pingDatabase(db: Database): Promise<true> {
  await db.query(sql`SELECT 1`);
  return true;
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
  // callers can't interleave statements inside one BEGIN…COMMIT. Statements
  // outside a transaction wait too: run now, they would be rolled back with
  // a transaction they have nothing to do with.
  let chain: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  const transactions = new Transactions();
  const inOrder = <T>(run: () => Promise<T>): Promise<T> => {
    waiting++;
    const p = chain.then(run, run).finally(() => { waiting--; });
    chain = p.catch(() => undefined);
    return p;
  };
  const make = (own?: Scope): ScopedDatabase => {
    const root = own?.root;
    // Also for code that uses `db` instead of `tx` inside a transaction.
    const scope = () => transactions.innermost(root);
    const statement = <T>(run: () => T): Promise<T> => (root || waiting === 0 || scope() ? (async () => { assertOpen(own); return run(); })() : inOrder(async () => run()));
    return {
    dialect: 'sqlite',
    [OPEN_SCOPE]: scope,
    async query<T>(q: SqlQuery) {
      assertQuery(q);
      return dbSpan('sqlite', 'query', q, () => statement(() => handle.prepare(toSqlitePlaceholders(q.text)).all(...q.values.map(sqliteValue)) as T[]));
    },
    async execute(q) {
      assertQuery(q);
      return dbSpan('sqlite', 'execute', q, () => statement(() => ({ rowsAffected: Number(handle.prepare(toSqlitePlaceholders(q.text)).run(...q.values.map(sqliteValue)).changes) })));
    },
    exec(script) {
      return statement(() => handle.exec(script));
    },
    async transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T> {
      assertOpen(own);
      const parent = scope() ?? root;
      if (parent) return transactions.nested(parent, async (text) => handle.exec(text), (inner) => fn(make(inner)));
      return inOrder(() => transactions.run((outer) => fn(make(outer)), {
        begin: async () => handle.exec('BEGIN IMMEDIATE'),
        commit: async () => handle.exec('COMMIT'),
        // SQLite may already have rolled back (e.g. after SQLITE_FULL);
        // the original error is the one that matters.
        rollback: async () => { try { handle.exec('ROLLBACK'); } catch { /* see above */ } },
      }));
    },
    async close() {
      if (!root) handle.close?.();
    },
    };
  };
  return make();
}

export interface SqliteOptions {
  /** Wait this long for another process to finish writing (default 5 s) before "database is locked". */
  busyTimeoutMs?: number;
  /** Write-ahead log: readers and one writer at the same time. Copy the `-wal` file too when backing up by copying. */
  wal?: boolean;
}

/**
 * Opens a SQLite database with Node's built-in `node:sqlite` (without a flag
 * from Node 22.13), falling back to the optional `better-sqlite3` package.
 * Makes the folder when it is missing. In production the app needs the right
 * to write there, such as `fs:write:./data` for `data/app.db`; the error says so.
 */
export async function openSqlite(path = ':memory:', options: SqliteOptions = {}): Promise<Database> {
  const onDisk = path !== ':memory:' && path !== '' && !path.startsWith('file:');
  const handle = onDisk
    ? await withWriteAccess(dirname(path), () => {
        ensureFolder(dirname(path));
        return openHandle(path);
      })
    : await openHandle(path);
  handle.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(options.busyTimeoutMs ?? 5000))}; PRAGMA foreign_keys = ON;${options.wal && onDisk ? ' PRAGMA journal_mode = WAL;' : ''}`);
  return sqliteAdapter(handle);
}

async function openHandle(path: string): Promise<SqliteLike> {
  // Node announces on every start that node:sqlite is experimental.
  const emitWarning = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: never[]) => {
    if (!/^SQLite is an experimental/.test(String(warning))) emitWarning.call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  let mod: { DatabaseSync: new (p: string) => SqliteLike } | undefined;
  try {
    mod = (await import('node:sqlite')) as unknown as typeof mod;
  } catch (e) {
    if ((e as { code?: string }).code !== 'ERR_UNKNOWN_BUILTIN_MODULE' && !/sqlite/i.test(String(e))) throw e;
  } finally {
    process.emitWarning = emitWarning;
  }
  if (mod) return new mod.DatabaseSync(path);
  const bs = (await import('better-sqlite3').catch((e: unknown) => {
    throw new Error(`SQLite is built into Node 22.13 and later, and this is Node ${process.versions.node} without it. Use a newer Node, or install the package better-sqlite3.`, { cause: e });
  })) as unknown as { default: new (p: string) => SqliteLike };
  return new bs.default(path);
}
