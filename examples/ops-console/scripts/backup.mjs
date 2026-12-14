#!/usr/bin/env node
/**
 * Encrypted online backups of the console's SQLite database, following the
 * repo's restore-drill approach (docs/deploy/backups.md):
 *
 *   node scripts/backup.mjs create [--db data/ops.sqlite] [--out backups]
 *   node scripts/backup.mjs restore <file.plb> [--db data/ops.sqlite]
 *
 * create: `VACUUM INTO` (consistent while the app is serving), then
 * AES-256-GCM with PLEDGE_BACKUP_KEY (64 hex chars) in the "PLB1" format
 * (magic | iv(12) | tag(16) | ciphertext) and a `.sha256` file next to it.
 * restore: verifies the checksum, decrypts (authenticated: a modified file
 * is refused), checks integrity and foreign keys, then writes the database.
 * Never restore over a running server: stop it first.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_ROOT, loadAppEnv } from './env.mjs';

const MAGIC = Buffer.from('PLB1');

export function backupKey(env = process.env) {
  const hex = env.PLEDGE_BACKUP_KEY ?? loadAppEnv().env.PLEDGE_BACKUP_KEY;
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) throw new Error('PLEDGE_BACKUP_KEY must be 64 hex characters (32 bytes)');
  return Buffer.from(hex, 'hex');
}

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export function encrypt(plain, key) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
}

export function decrypt(blob, key) {
  if (blob.length < 32 || !blob.subarray(0, 4).equals(MAGIC)) throw new Error('not a PLB1 backup');
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(4, 16));
  d.setAuthTag(blob.subarray(16, 32));
  return Buffer.concat([d.update(blob.subarray(32)), d.final()]);
}

/** Online, consistent snapshot → encrypted file + checksum. Returns the file path. */
export function createBackup(dbPath, outDir, key, now = new Date()) {
  mkdirSync(outDir, { recursive: true });
  const tmp = join(outDir, `.snapshot-${process.pid}-${Date.now()}.sqlite`);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.prepare('VACUUM INTO ?').run(tmp);
  } finally {
    db.close();
  }
  const blob = encrypt(readFileSync(tmp), key);
  rmSync(tmp, { force: true });
  const file = join(outDir, `ops-${now.toISOString().replace(/[:.]/g, '-')}.plb`);
  writeFileSync(file, blob, { mode: 0o600 });
  writeFileSync(`${file}.sha256`, `${sha256(blob)}  ${basename(file)}\n`);
  return file;
}

/** Checks a decrypted snapshot before it replaces anything. */
export function checkSnapshot(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    const migrations = db.prepare('SELECT COUNT(*) AS n FROM pledge_migrations').get().n;
    return { ok: integrity.join() === 'ok' && fk.length === 0 && migrations > 0, integrity: integrity.join(), foreignKeyViolations: fk.length, migrations };
  } finally {
    db.close();
  }
}

export function restoreBackup(file, dbPath, key) {
  const blob = readFileSync(file);
  const recorded = readFileSync(`${file}.sha256`, 'utf8').split(/\s+/)[0];
  if (sha256(blob) !== recorded) throw new Error('checksum mismatch: the backup file was modified or truncated');
  const plain = decrypt(blob, key);
  const staged = `${dbPath}.restore-${process.pid}`;
  mkdirSync(dirname(dbPath), { recursive: true });
  writeFileSync(staged, plain, { mode: 0o600 });
  const check = checkSnapshot(staged);
  if (!check.ok) {
    rmSync(staged, { force: true });
    throw new Error(`restored snapshot failed checks: ${JSON.stringify(check)}`);
  }
  for (const suffix of ['-wal', '-shm']) rmSync(`${dbPath}${suffix}`, { force: true });
  renameSync(staged, dbPath);
  return check;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (name, fallback) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : fallback;
  };
  const dbPath = resolve(APP_ROOT, opt('--db', process.env.OPS_DB_PATH ?? 'data/ops.sqlite'));
  try {
    if (cmd === 'create') {
      const file = createBackup(dbPath, resolve(APP_ROOT, opt('--out', 'backups')), backupKey());
      console.log(`✓ backup written: ${file}`);
    } else if (cmd === 'restore' && rest[0] && existsSync(rest[0])) {
      const check = restoreBackup(resolve(rest[0]), dbPath, backupKey());
      console.log(`✓ restored to ${dbPath} (${check.migrations} migrations, integrity ${check.integrity})`);
    } else {
      console.error('usage: node scripts/backup.mjs create [--db path] [--out dir] | restore <file.plb> [--db path]');
      process.exit(2);
    }
  } catch (e) {
    console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
