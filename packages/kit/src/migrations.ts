/**
 * Migrations runner (ROADMAP goal 78): ordered files, checksums, an applied
 * table. Each migration runs in its own transaction together with its
 * bookkeeping row. Editing an already-applied migration is refused (the
 * checksum no longer matches) — write a new migration instead.
 *
 * Safe migrations (ROADMAP-2 goal 185): during a rolling deploy the old app
 * version still runs against the new schema, so a migration must never
 * remove or rename something the running code uses. Destructive statements
 * (DROP COLUMN, DROP TABLE, RENAME, column type changes, TRUNCATE) follow
 * expand/contract: an earlier migration, applied in an earlier deploy,
 * marks the column or table with `-- pledge:deprecate users.legacy_email`
 * (expand: the code stops using it), and only a later migration drops it
 * (contract). `runMigrations` refuses an unannounced destructive change;
 * `-- pledge:unsafe <reason>` in the migration accepts it explicitly. On
 * Postgres every migration also runs under `SET LOCAL lock_timeout`, so a
 * migration waiting on a busy table fails fast instead of queueing every
 * query behind its lock.
 */

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql, type Database } from './db';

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

// ── Expand/contract safety (ROADMAP-2 goal 185) ─────────────────────────────

export type MigrationFindingKind = 'drop-column' | 'drop-table' | 'rename' | 'alter-type' | 'truncate';

export interface MigrationFinding {
  migration: string;
  kind: MigrationFindingKind;
  /** `table.column` or `table`, lowercased, unquoted, without schema. */
  target: string;
  statement: string;
  message: string;
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const QNAME = String.raw`${IDENT}(?:\s*\.\s*${IDENT})?`;

/** Last part of a (schema-qualified, maybe quoted) name, unquoted and lowercased. */
function unquote(name: string): string {
  const parts = name.trim().match(new RegExp(IDENT, 'g')) ?? [name.trim()];
  const last = parts[parts.length - 1];
  return (last.startsWith('"') ? last.slice(1, -1).replace(/""/g, '"') : last).toLowerCase();
}

/** Splits a script into statements (outside quotes), comments removed, whitespace collapsed. */
function statements(script: string): string[] {
  const out: string[] = [];
  let cur = '';
  const push = (): void => {
    const t = cur.trim().replace(/\s+/g, ' ');
    if (t) out.push(t);
    cur = '';
  };
  for (let i = 0; i < script.length; i++) {
    const ch = script[i];
    if (ch === '-' && script[i + 1] === '-') {
      const nl = script.indexOf('\n', i);
      i = nl < 0 ? script.length : nl;
      cur += ' ';
    } else if (ch === '/' && script[i + 1] === '*') {
      const end = script.indexOf('*/', i + 2);
      i = end < 0 ? script.length : end + 1;
      cur += ' ';
    } else if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < script.length) {
        if (script[j] === ch) {
          if (script[j + 1] === ch) { j += 2; continue; }
          break;
        }
        j++;
      }
      cur += script.slice(i, j + 1);
      i = j;
    } else if (ch === ';') {
      push();
    } else {
      cur += ch;
    }
  }
  push();
  return out;
}

/** Splits on commas that are not inside parentheses or quotes. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = '';
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** `-- pledge:deprecate a.b, c` markers (lowercased, unquoted targets). */
function deprecations(script: string): string[] {
  const out: string[] = [];
  for (const m of script.matchAll(/--\s*pledge:deprecate\s+([^\r\n]+)/gi)) {
    for (const t of m[1].split(',')) {
      const v = t.trim().replace(/"/g, '').toLowerCase();
      if (v) out.push(v);
    }
  }
  return out;
}

function isUnsafeAccepted(script: string): boolean {
  return /--\s*pledge:unsafe\s+\S/i.test(script);
}

const ALTER_RE = new RegExp(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${QNAME})\s+(.*)$`, 'i');
const DROP_COL_RE = new RegExp(String.raw`^DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(${IDENT})`, 'i');
const DROP_OTHER_RE = /^DROP\s+(?:CONSTRAINT|DEFAULT|NOT\s+NULL|IDENTITY|EXPRESSION|INDEX)\b/i;
const RENAME_COL_RE = new RegExp(String.raw`^RENAME\s+(?:COLUMN\s+)?(${IDENT})\s+TO\s+`, 'i');
const ALTER_TYPE_RE = new RegExp(String.raw`^ALTER\s+(?:COLUMN\s+)?(${IDENT})\s+(?:SET\s+DATA\s+)?TYPE\b`, 'i');
const DROP_TABLE_RE = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(.+?)(?:\s+(?:CASCADE|RESTRICT))?$/i;
const TRUNCATE_RE = /^TRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?(.+?)(?:\s+(?:RESTART|CONTINUE)\s+IDENTITY)?(?:\s+(?:CASCADE|RESTRICT))?$/i;

/** Destructive statements in one migration (no expand/contract reasoning). */
export function destructiveStatements(m: Migration): Array<Omit<MigrationFinding, 'message'>> {
  const found: Array<Omit<MigrationFinding, 'message'>> = [];
  for (const st of statements(m.sql)) {
    const alter = ALTER_RE.exec(st);
    if (alter) {
      const table = unquote(alter[1]);
      for (const action of splitTopLevel(alter[2])) {
        const drop = DROP_COL_RE.exec(action);
        if (drop && !DROP_OTHER_RE.test(action)) {
          found.push({ migration: m.id, kind: 'drop-column', target: `${table}.${unquote(drop[1])}`, statement: st });
        } else if (/^RENAME\s+TO\s+/i.test(action)) {
          found.push({ migration: m.id, kind: 'rename', target: table, statement: st });
        } else if (RENAME_COL_RE.test(action) && !/^RENAME\s+CONSTRAINT\b/i.test(action)) {
          found.push({ migration: m.id, kind: 'rename', target: `${table}.${unquote(RENAME_COL_RE.exec(action)![1])}`, statement: st });
        } else if (ALTER_TYPE_RE.test(action)) {
          found.push({ migration: m.id, kind: 'alter-type', target: `${table}.${unquote(ALTER_TYPE_RE.exec(action)![1])}`, statement: st });
        }
      }
      continue;
    }
    const dropTable = DROP_TABLE_RE.exec(st);
    if (dropTable) {
      for (const t of dropTable[1].split(',')) found.push({ migration: m.id, kind: 'drop-table', target: unquote(t), statement: st });
      continue;
    }
    const truncate = TRUNCATE_RE.exec(st);
    if (truncate) {
      for (const t of truncate[1].split(',')) found.push({ migration: m.id, kind: 'truncate', target: unquote(t), statement: st });
    }
  }
  return found;
}

/**
 * Expand/contract check. A DROP COLUMN / DROP TABLE is flagged unless an
 * *earlier* migration deprecated its target (`-- pledge:deprecate t.c`, or
 * the whole table) — and, when `applied` is given, that migration was
 * already applied before this run (an earlier deploy), so code that still
 * used the column never meets the drop. Renames, type changes and TRUNCATE
 * have no safe contract form and are always flagged. Already-applied
 * migrations are history and never flagged. `-- pledge:unsafe <reason>`
 * accepts a migration as is.
 */
export function checkMigrationSafety(migrations: readonly Migration[], opts: { applied?: Iterable<string> } = {}): MigrationFinding[] {
  const sorted = [...migrations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const applied = opts.applied ? new Set(opts.applied) : null;
  const findings: MigrationFinding[] = [];
  const deprecatedBy = new Map<string, string>();
  for (const m of sorted) {
    if (!applied?.has(m.id) && !isUnsafeAccepted(m.sql)) {
      for (const f of destructiveStatements(m)) {
        const isDrop = f.kind === 'drop-column' || f.kind === 'drop-table';
        const by = deprecatedBy.get(f.target) ?? (f.kind === 'drop-column' ? deprecatedBy.get(f.target.split('.')[0]) : undefined);
        if (isDrop && by && (!applied || applied.has(by))) continue;
        let message: string;
        if (isDrop) {
          message = by
            ? `${m.id}: drops ${f.target}, deprecated by ${by} in the same deploy — apply ${by} in an earlier deploy first (the old code may still use it)`
            : `${m.id}: drops ${f.target} without a prior expand step — first ship \`-- pledge:deprecate ${f.target}\` with code that no longer uses it, then drop it in a later deploy`;
        } else if (f.kind === 'rename') {
          message = `${m.id}: renames ${f.target} — the old code still uses the old name during the deploy; add the new one, backfill, switch the code, then deprecate and drop the old one`;
        } else if (f.kind === 'alter-type') {
          message = `${m.id}: changes the type of ${f.target} (rewrites and locks the table; the old code may write the old type) — add a new column, backfill, switch, then drop`;
        } else {
          message = `${m.id}: truncates ${f.target}`;
        }
        findings.push({ ...f, message });
      }
    }
    for (const d of deprecations(m.sql)) if (!deprecatedBy.has(d)) deprecatedBy.set(d, m.id);
  }
  return findings;
}

export class UnsafeMigrationError extends Error {
  readonly findings: MigrationFinding[];
  constructor(findings: MigrationFinding[]) {
    super(
      `unsafe migration(s):\n${findings.map((f) => `  - ${f.message}`).join('\n')}\n` +
        'Add `-- pledge:unsafe <reason>` to a migration to accept it explicitly.',
    );
    this.name = 'UnsafeMigrationError';
    this.findings = findings;
  }
}

export interface RunMigrationsOptions {
  now?: () => Date;
  /** Refuse destructive migrations without a prior expand step (default `'error'`). */
  safety?: 'error' | 'off';
  /** Postgres `lock_timeout` for each migration's transaction, in ms (default 5000; 0 disables). */
  lockTimeoutMs?: number;
}

export async function runMigrations(db: Database, migrations: Migration[], opts: RunMigrationsOptions = {}): Promise<MigrationResult> {
  const now = opts.now ?? (() => new Date());
  const ids = new Set<string>();
  for (const m of migrations) {
    if (!ID_RE.test(m.id)) throw new Error(`migration id must look like 0001_name: ${JSON.stringify(m.id)}`);
    if (ids.has(m.id)) throw new Error(`duplicate migration id ${m.id}`);
    ids.add(m.id);
  }
  const sorted = [...migrations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  await db.exec(`CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  const rows = await db.query<{ id: string; checksum: string }>(sql`SELECT id, checksum FROM ${sql.identifier(MIGRATIONS_TABLE)} ORDER BY id`);
  const applied = new Map(rows.map((r) => [r.id, r.checksum]));

  for (const [id, checksum] of applied) {
    const m = sorted.find((x) => x.id === id);
    if (!m) throw new Error(`migration ${id} is applied in the database but missing from the migrations list`);
    if (migrationChecksum(m.sql) !== checksum) {
      throw new Error(`migration ${id} was modified after it was applied (checksum mismatch); add a new migration instead`);
    }
  }
  const lastApplied = [...applied.keys()].sort().pop();
  if (opts.safety !== 'off') {
    const findings = checkMigrationSafety(sorted, { applied: applied.keys() });
    if (findings.length) throw new UnsafeMigrationError(findings);
  }
  const lockTimeoutMs = Math.max(0, Math.floor(opts.lockTimeoutMs ?? 5000));
  const secured = db.dialect === 'postgres' && sorted.some((m) => /ROW\s+LEVEL\s+SECURITY/i.test(m.sql));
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
      // Fail fast instead of queueing every query behind a lock wait.
      if (db.dialect === 'postgres' && lockTimeoutMs > 0) await tx.exec(`SET LOCAL lock_timeout = '${lockTimeoutMs}ms'`);
      // Row-level security hides every row from a migration too, unless it says it is for all tenants.
      if (secured) await tx.exec("SET LOCAL pledge.tenant = '*'");
      await tx.exec(m.sql);
      await tx.execute(sql`INSERT INTO ${sql.identifier(MIGRATIONS_TABLE)} (id, checksum, applied_at) VALUES (${m.id}, ${migrationChecksum(m.sql)}, ${now().toISOString()})`);
    });
    result.applied.push(m.id);
  }
  return result;
}
