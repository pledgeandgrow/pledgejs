import { sql, type Database } from '@pledgestack/kit';

/**
 * A `SecurityKeyValueStore` (pledgestack-auth) on the app's own database:
 * session records, lockout counters, TOTP replay guards and PII reveal
 * grants survive a restart and are shared by every process that opens the
 * same file. The framework ships memory and Redis stores only.
 */
export interface KvStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs?: number): Promise<void>;
  delete(key: string): Promise<void>;
  /** Removes expired keys; returns how many. */
  sweep(): Promise<number>;
  /** Live keys with this prefix (health page counters). */
  count(prefix: string): Promise<number>;
}

export function sqliteKvStore(db: Database, now: () => number = Date.now): KvStore {
  return {
    async get(key) {
      const [row] = await db.query<{ value: string; expires_at: number | null }>(
        sql`SELECT value, expires_at FROM kv_store WHERE key = ${key}`,
      );
      if (!row) return null;
      if (row.expires_at !== null && row.expires_at <= now()) {
        await db.execute(sql`DELETE FROM kv_store WHERE key = ${key} AND expires_at <= ${now()}`);
        return null;
      }
      return row.value;
    },
    async set(key, value, ttlMs) {
      const expires = ttlMs === undefined ? null : now() + Math.max(1, Math.floor(ttlMs));
      await db.execute(sql`INSERT INTO kv_store (key, value, expires_at) VALUES (${key}, ${value}, ${expires})
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`);
    },
    async delete(key) {
      await db.execute(sql`DELETE FROM kv_store WHERE key = ${key}`);
    },
    async sweep() {
      return (await db.execute(sql`DELETE FROM kv_store WHERE expires_at IS NOT NULL AND expires_at <= ${now()}`)).rowsAffected;
    },
    async count(prefix) {
      // Escape LIKE wildcards: the prefix is a constant, but keep the query honest.
      const pattern = `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const [row] = await db.query<{ n: number }>(
        sql`SELECT COUNT(*) AS n FROM kv_store WHERE key LIKE ${pattern} ESCAPE '\\' AND (expires_at IS NULL OR expires_at > ${now()})`,
      );
      return Number(row?.n ?? 0);
    },
  };
}
