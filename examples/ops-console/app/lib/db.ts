import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadMigrations, openSqlite, runMigrations, sql, type Database, type MigrationResult } from '@pledgestack/kit';

/**
 * SQLite through the kit adapter (Node's built-in `node:sqlite`). The kit
 * opens the file with SQLite's defaults, so the pragmas a server needs are
 * set here (see FRICTION.md: foreign keys are off and there is no busy
 * timeout unless the app turns them on).
 */
export const PRAGMAS = [
  'PRAGMA journal_mode = WAL',
  'PRAGMA foreign_keys = ON',
  'PRAGMA busy_timeout = 5000',
  'PRAGMA synchronous = NORMAL',
];

/** `migrations/` next to the app (the server runs with the app root as its working directory). */
export function migrationsDir(root = process.cwd()): string {
  return join(root, 'migrations');
}

/** Database file: OPS_DB_PATH, default `data/ops.sqlite` under the app root. */
export function databasePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.OPS_DB_PATH === ':memory:' ? ':memory:' : resolve(env.OPS_DB_PATH ?? join('data', 'ops.sqlite'));
}

export async function openDatabase(path: string): Promise<Database> {
  if (path !== ':memory:') {
    const dir = dirname(path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }
  const db = await openSqlite(path);
  for (const p of PRAGMAS) await db.exec(p);
  return db;
}

export async function migrate(db: Database, dir = migrationsDir()): Promise<MigrationResult> {
  return runMigrations(db, loadMigrations(dir));
}

/** Liveness of the database: a trivial query plus SQLite's own quick check. */
export async function databaseCheck(db: Database): Promise<{ ok: boolean; detail: string }> {
  try {
    const [row] = await db.query<{ quick_check: string }>(sql`PRAGMA quick_check`);
    const ok = row?.quick_check === 'ok';
    return { ok, detail: ok ? 'quick_check ok' : `quick_check: ${row?.quick_check ?? 'no result'}` };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }
}
