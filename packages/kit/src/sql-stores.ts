/**
 * The stores the kit and the auth package need, on the app's own database, so
 * several instances share them and a restart keeps them. SQLite and Postgres.
 */
import { createAuditLog, AuditConflictError, GENESIS_HASH, verifyAuditChain, type AuditChainResult, type AuditEvent, type AuditLog } from './audit';
import { createOnce, openTransaction, sql, type Database } from './db';
import type { FlagStore } from './flags';
import type { IdempotencyStore } from './webhooks';

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs?: number): Promise<void>;
  /** Stores the value only when the key is free (or expired): true for one caller only. */
  add(key: string, value: string, ttlMs?: number): Promise<boolean>;
  delete(key: string): Promise<void>;
  /** Adds 1 in one statement: no two instances get the same number. */
  increment?(key: string, ttlMs: number, extend?: boolean): Promise<number>;
  /** Runs `fn` as one transaction, or as part of the one around it. */
  atomic?<T>(fn: () => Promise<T>): Promise<T>;
  /** Whether the calling code runs inside an open transaction of the store's database. */
  inTransaction?(): boolean;
}

const SWEEP_EVERY_MS = 3_600_000;

/**
 * Keys with an expiry in the table `pledge_kv`. Fits everything that takes a
 * `SecurityKeyValueStore`: `defineAuth({ session: { store } })`, account
 * lockout, TOTP replay guards. Expired rows are deleted once an hour.
 *
 * Failed sign-ins (`increment`) and `add` are safe across instances. One-time
 * codes are read and then written, one request after the other within a
 * process: a code sent to two instances on Postgres at the same moment may
 * pass on both.
 */
export function sqlKeyValueStore(db: Database, options: { now?: () => number } = {}): KeyValueStore {
  const now = options.now ?? Date.now;
  const init = createOnce(db, `CREATE TABLE IF NOT EXISTS "pledge_kv" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL, "expires_at" BIGINT);
CREATE INDEX IF NOT EXISTS "pledge_kv_expires_idx" ON "pledge_kv" ("expires_at");`);
  let nextSweep = 0;
  const expiry = (ttlMs?: number) => (ttlMs === undefined ? null : now() + Math.max(1, Math.floor(ttlMs)));
  const write = async () => {
    await init();
    if (now() < nextSweep) return;
    nextSweep = now() + SWEEP_EVERY_MS;
    await db.execute(sql`DELETE FROM pledge_kv WHERE expires_at <= ${now()}`);
  };
  return {
    async get(key) {
      await init();
      const [row] = await db.query<{ value: string }>(sql`SELECT value FROM pledge_kv WHERE key = ${key} AND (expires_at IS NULL OR expires_at > ${now()})`);
      return row?.value ?? null;
    },
    async set(key, value, ttlMs) {
      await write();
      await db.execute(sql`INSERT INTO pledge_kv (key, value, expires_at) VALUES (${key}, ${value}, ${expiry(ttlMs)})
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`);
    },
    async add(key, value, ttlMs) {
      await write();
      const { rowsAffected } = await db.execute(sql`INSERT INTO pledge_kv (key, value, expires_at) VALUES (${key}, ${value}, ${expiry(ttlMs)})
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at WHERE pledge_kv.expires_at <= ${now()}`);
      return rowsAffected === 1;
    },
    async delete(key) {
      await init();
      await db.execute(sql`DELETE FROM pledge_kv WHERE key = ${key}`);
    },
    async increment(key, ttlMs, extend = false) {
      await write();
      const [row] = await db.query<{ value: string }>(sql`INSERT INTO pledge_kv (key, value, expires_at) VALUES (${key}, '1', ${expiry(ttlMs)})
        ON CONFLICT (key) DO UPDATE SET
          value = CASE WHEN pledge_kv.expires_at <= ${now()} THEN '1' ELSE CAST(CAST(pledge_kv.value AS BIGINT) + 1 AS TEXT) END,
          expires_at = CASE WHEN pledge_kv.expires_at <= ${now()} OR ${extend ? 1 : 0} = 1 THEN excluded.expires_at ELSE pledge_kv.expires_at END
        RETURNING value`);
      return Number(row.value);
    },
    // One connection does everything on SQLite. On Postgres `fn` would need a
    // second one from the pool while this one waits: enough sign-ins at once
    // would block each other.
    ...(db.dialect === 'sqlite' ? {
      atomic: <T>(fn: () => Promise<T>) => db.transaction(() => fn()),
      inTransaction: () => openTransaction(db) !== undefined,
    } : {}),
  };
}

/** `webhook({ store })`: a delivery is handled once, whichever instance receives it. */
export function sqlIdempotencyStore(db: Database, options: { now?: () => number } = {}): IdempotencyStore {
  const kv = sqlKeyValueStore(db, options);
  return {
    claim: (id, ttlSeconds) => kv.add(`webhook:${id}`, '1', ttlSeconds * 1000),
    release: (id) => kv.delete(`webhook:${id}`),
  };
}

/** Flag rules in the table `pledge_flags`. */
export function sqlFlagStore(db: Database): FlagStore {
  const init = createOnce(db, `CREATE TABLE IF NOT EXISTS "pledge_flags" ("flag" TEXT NOT NULL, "tenant" TEXT NOT NULL, "role" TEXT NOT NULL, "enabled" INTEGER NOT NULL, PRIMARY KEY ("flag", "tenant", "role"));`);
  return {
    async rules(flag) {
      await init();
      const rows = await db.query<{ tenant: string; role: string; enabled: number | string }>(sql`SELECT tenant, role, enabled FROM pledge_flags WHERE flag = ${flag}`);
      return rows.map((r) => ({ flag, ...(r.tenant ? { tenant: r.tenant } : {}), ...(r.role ? { role: r.role } : {}), enabled: Number(r.enabled) === 1 }));
    },
    async set(rule) {
      await init();
      await db.execute(sql`INSERT INTO pledge_flags (flag, tenant, role, enabled) VALUES (${rule.flag}, ${rule.tenant ?? ''}, ${rule.role ?? ''}, ${rule.enabled ? 1 : 0})
        ON CONFLICT (flag, tenant, role) DO UPDATE SET enabled = excluded.enabled`);
    },
    async remove(rule) {
      await init();
      await db.execute(sql`DELETE FROM pledge_flags WHERE flag = ${rule.flag} AND tenant = ${rule.tenant ?? ''} AND role = ${rule.role ?? ''}`);
    },
  };
}

export interface SqlAuditLog extends AuditLog {
  /** Newest first; `before` is the `seq` to continue from. */
  list(filter?: { tenant?: string; actor?: string; action?: string; target?: string; outcome?: AuditEvent['outcome']; before?: number; limit?: number }): Promise<AuditEvent[]>;
  /** Checks the whole stored chain: an entry changed, removed or reordered breaks it. */
  verify(): Promise<AuditChainResult>;
}

/**
 * The audit log in the table `pledge_audit`: one hash chain, continued after
 * a restart and shared by every instance (`setDefaultAuditLog(sqlAuditLog(db))`).
 */
export function sqlAuditLog(db: Database, options: { now?: () => Date } = {}): SqlAuditLog {
  const init = createOnce(db, `CREATE TABLE IF NOT EXISTS "pledge_audit" ("seq" BIGINT PRIMARY KEY, "at" TEXT NOT NULL, "actor" TEXT, "action" TEXT NOT NULL, "target" TEXT, "outcome" TEXT NOT NULL, "hash" TEXT NOT NULL, "entry" TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS "pledge_audit_actor_idx" ON "pledge_audit" ("actor");
CREATE INDEX IF NOT EXISTS "pledge_audit_target_idx" ON "pledge_audit" ("target");`);
  const log = createAuditLog({
    now: options.now,
    lane: () => openTransaction(db)?.root,
    resume: async () => {
      await init();
      const [last] = await db.query<{ seq: number | string; hash: string }>(sql`SELECT seq, hash FROM pledge_audit ORDER BY seq DESC LIMIT 1`);
      return last && { seq: Number(last.seq), hash: last.hash };
    },
    sinks: [{
      async write(e) {
        // The number is the key: of two instances that continue the same entry, one tries again.
        const { rowsAffected } = await db.execute(sql`INSERT INTO pledge_audit (seq, at, actor, action, target, outcome, hash, entry)
          VALUES (${e.seq}, ${e.at}, ${e.actor}, ${e.action}, ${e.target ?? null}, ${e.outcome}, ${e.hash ?? ''}, ${JSON.stringify(e)}) ON CONFLICT (seq) DO NOTHING`);
        if (rowsAffected !== 1) throw new AuditConflictError(e.seq);
      },
    }],
  });
  const parse = (rows: Array<{ entry: string }>) => rows.map((r) => JSON.parse(r.entry) as AuditEvent);
  return {
    ...log,
    async list(filter = {}) {
      await init();
      const conditions = [sql`1 = 1`];
      if (filter.tenant !== undefined) conditions.push(db.dialect === 'postgres' ? sql`entry::json->>'tenant' = ${filter.tenant}` : sql`json_extract(entry, '$.tenant') = ${filter.tenant}`);
      if (filter.actor !== undefined) conditions.push(sql`actor = ${filter.actor}`);
      if (filter.action !== undefined) conditions.push(sql`action = ${filter.action}`);
      if (filter.target !== undefined) conditions.push(sql`target = ${filter.target}`);
      if (filter.outcome !== undefined) conditions.push(sql`outcome = ${filter.outcome}`);
      if (filter.before !== undefined) conditions.push(sql`seq < ${filter.before}`);
      const limit = Math.min(Math.max(1, Math.floor(filter.limit ?? 50)), 500);
      return parse(await db.query<{ entry: string }>(sql`SELECT entry FROM pledge_audit WHERE ${sql.join(conditions, sql` AND `)} ORDER BY seq DESC LIMIT ${limit}`));
    },
    async verify() {
      await init();
      return verifyAuditChain(parse(await db.query<{ entry: string }>(sql`SELECT entry FROM pledge_audit ORDER BY seq`)), GENESIS_HASH);
    },
  };
}
