/**
 * Migrations runner (ROADMAP goal 78): ordered files, checksums, an applied
 * table. Each migration runs in its own transaction together with its
 * bookkeeping row. Editing an already-applied migration is refused (the
 * checksum no longer matches) — write a new migration instead.
 */

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from './db';

export interface Migration {
  /** Sortable id, e.g. `0001_create_orders`. */
  id: string;
  sql: string;
}

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export const MIGRATIONS_TABLE = 'pledge_migrations';
const ID_RE = /^\d{4,}_[a-z0-9_]+$/;

export function migrationChecksum(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
}

/** Loads `NNNN_name.sql` files from `dir`, sorted by id. Other files are ignored. */
export function loadMigrations(dir: string): Migration[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql') && ID_RE.test(f.slice(0, -4)))
    .sort()
    .map((f) => ({ id: f.slice(0, -4), sql: readFileSync(join(dir, f), 'utf8') }));
}

export async function runMigrations(db: Database, migrations: Migration[], opts: { now?: () => Date } = {}): Promise<MigrationResult> {
  const now = opts.now ?? (() => new Date());
  const ids = new Set<string>();
  for (const m of migrations) {
    if (!ID_RE.test(m.id)) throw new Error(`migration id must look like 0001_name: ${JSON.stringify(m.id)}`);
    if (ids.has(m.id)) throw new Error(`duplicate migration id ${m.id}`);
    ids.add(m.id);
  }
  const sorted = [...migrations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  await db.exec(`CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  const rows = await db.query<{ id: string; checksum: string }>({ text: `SELECT id, checksum FROM ${MIGRATIONS_TABLE} ORDER BY id`, values: [] });
  const applied = new Map(rows.map((r) => [r.id, r.checksum]));

  for (const [id, checksum] of applied) {
    const m = sorted.find((x) => x.id === id);
    if (!m) throw new Error(`migration ${id} is applied in the database but missing from the migrations list`);
    if (migrationChecksum(m.sql) !== checksum) {
      throw new Error(`migration ${id} was modified after it was applied (checksum mismatch); add a new migration instead`);
    }
  }
  const lastApplied = [...applied.keys()].sort().pop();
  const result: MigrationResult = { applied: [], skipped: [] };
  for (const m of sorted) {
    if (applied.has(m.id)) {
      result.skipped.push(m.id);
      continue;
    }
    if (lastApplied && m.id < lastApplied) {
      throw new Error(`migration ${m.id} sorts before the already-applied ${lastApplied}; renumber it`);
    }
    await db.transaction(async (tx) => {
      await tx.exec(m.sql);
      await tx.execute({
        text: `INSERT INTO ${MIGRATIONS_TABLE} (id, checksum, applied_at) VALUES ($1, $2, $3)`,
        values: [m.id, migrationChecksum(m.sql), now().toISOString()],
      });
    });
    result.applied.push(m.id);
  }
  return result;
}
