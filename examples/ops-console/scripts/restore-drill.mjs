#!/usr/bin/env node
/**
 * Backup and restore drill for the ops console (the repo's
 * scripts/restore-drill.mjs approach, on the real app):
 *
 *   node scripts/restore-drill.mjs        (after `pledge build`)
 *
 *  1. start the built app on a fresh seeded database and use it (sign in);
 *  2. take an encrypted online backup while it serves;
 *  3. write more data after the backup, stop the server, lose the database;
 *  4. a tampered backup is refused;
 *  5. restore; integrity, foreign keys, migrations, row counts and the
 *     audit hash chain match the moment of the backup;
 *  6. start the app on the restored database: ready, the session issued
 *     before the backup still works, the audit chain verifies over HTTP.
 *
 * Exit 0 only if every step passes. Port 4311.
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join, relative } from 'node:path';
import { verifyAuditChain, GENESIS_HASH } from 'pledgestack/kit';
import { backupKey, createBackup, restoreBackup } from './backup.mjs';
import { APP_ROOT, loadAppEnv } from './env.mjs';

// Windows holds the files of a stopped server for a moment: try again for a few seconds.
const removal = { recursive: true, force: true, maxRetries: 20, retryDelay: 200 };

const PORT = Number(process.env.OPS_DRILL_PORT ?? 4311);
const BASE = `http://127.0.0.1:${PORT}`;
// Under data/: the only place the sandboxed server may write (fs:write:./data).
mkdirSync(join(APP_ROOT, 'data'), { recursive: true });
const work = mkdtempSync(join(APP_ROOT, 'data', 'restore-drill-'));
const dbPath = join(work, 'ops.sqlite');
const { env } = loadAppEnv();
const key = backupKey();

function step(name, ok, detail = '') {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) throw new Error(`restore drill failed at: ${name}`);
}

/** Requests to the server this script spawned (loopback, fixed port). */
function local(path, init) {
  return fetch(new URL(path, BASE), init);
}

let server = null;
async function start() {
  server = spawn(process.execPath, [join(APP_ROOT, 'scripts/serve.mjs'), '--port', String(PORT), '--db', relative(APP_ROOT, dbPath)], {
    cwd: APP_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, OPS_DB_PATH: relative(APP_ROOT, dbPath) },
  });
  let log = '';
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) {
    try {
      if ((await local(`/api/readyz`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server did not become ready:\n${log}`);
}
async function stop() {
  if (!server) return;
  const s = server;
  server = null;
  const exited = new Promise((r) => s.once('exit', r));
  // Windows has no signals: killing serve.mjs can leave `pledge start` below it, with the database open.
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(s.pid), '/T', '/F'], { stdio: 'ignore' });
  else s.kill('SIGTERM');
  await Promise.race([exited, new Promise((r) => setTimeout(r, 10_000))]);
  if (s.exitCode === null) s.kill('SIGKILL');
}

/** Signs in through the real form (CSRF cookie + field). Returns the cookie header. */
async function signIn(email) {
  const page = await local(`/login`);
  const csrf = /name="_csrf" value="([^"]+)"/.exec(await page.text())[1];
  const jar = page.headers.getSetCookie().map((c) => c.split(';')[0]);
  const res = await local(`/api/auth/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: BASE, cookie: jar.join('; ') },
    body: new URLSearchParams({ _csrf: csrf, email, password: env.OPS_DEMO_PASSWORD }),
  });
  if (res.status !== 303 || res.headers.get('location') !== '/') throw new Error(`sign-in failed: ${res.status} ${res.headers.get('location')}`);
  return [...jar, ...res.headers.getSetCookie().map((c) => c.split(';')[0])].join('; ');
}

function snapshot(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const counts = {};
    for (const t of ['staff', 'customers', 'orders', 'refunds', 'audit_events', 'pledge_migrations']) counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    const entries = db.prepare('SELECT entry FROM audit_events ORDER BY seq').all().map((r) => JSON.parse(r.entry));
    const anchor = db.prepare('SELECT prev_hash FROM audit_anchor WHERE id = 1').get()?.prev_hash ?? GENESIS_HASH;
    return { counts, chain: verifyAuditChain(entries, anchor), lastHash: entries.at(-1)?.hash };
  } finally {
    db.close();
  }
}

let failed = false;
try {
  console.log('\n  Ops console restore drill\n');
  await start();
  const cookie = await signIn('ada@ops.example');
  const me = await local(`/`, { headers: { cookie } });
  step('app serves a seeded database and a staff member signs in', me.ok && (await me.text()).includes('Ada Admin'));

  const backup = createBackup(dbPath, join(work, 'backups'), key);
  const atBackup = snapshot(dbPath); // nothing writes between the backup and this read
  step('online encrypted backup taken while serving', readFileSync(backup).subarray(0, 4).toString() === 'PLB1', relative(work, backup));
  const plain = readFileSync(backup);
  step('backup is not readable SQLite (encrypted at rest)', !plain.includes(Buffer.from('SQLite format 3')));

  await signIn('grace@ops.example'); // a write after the backup: must not survive the restore
  await stop();
  for (const s of ['', '-wal', '-shm']) rmSync(`${dbPath}${s}`, removal);
  step('database lost', true);

  const tampered = join(work, 'tampered.plb');
  const bytes = Buffer.from(plain);
  bytes[bytes.length - 5] ^= 0xff;
  writeFileSync(tampered, bytes);
  copyFileSync(`${backup}.sha256`, `${tampered}.sha256`);
  let refused = false;
  try {
    restoreBackup(tampered, dbPath, key);
  } catch {
    refused = true;
  }
  step('a modified backup is refused (checksum)', refused);
  writeFileSync(`${tampered}.sha256`, `${(await import('./backup.mjs')).sha256(bytes)}  tampered.plb\n`);
  refused = false;
  try {
    restoreBackup(tampered, dbPath, key);
  } catch {
    refused = true;
  }
  step('a modified backup with a matching checksum is refused (GCM tag)', refused);

  const check = restoreBackup(backup, dbPath, key);
  step('restore: integrity and foreign keys', check.ok, `integrity ${check.integrity}, ${check.foreignKeyViolations} FK violations`);
  const restored = snapshot(dbPath);
  step('restore: migrations and row counts match the backup moment', JSON.stringify(restored.counts) === JSON.stringify(atBackup.counts), JSON.stringify(restored.counts));
  step('restore: audit hash chain verifies and ends where the backup did', restored.chain.ok && restored.lastHash === atBackup.lastHash, `${restored.chain.count} events`);

  await start();
  step('restored app is ready', (await local(`/api/readyz`)).ok);
  const again = await local(`/`, { headers: { cookie }, redirect: 'manual' });
  step('a session issued before the backup is still valid (sessions live in the database)', again.status === 200);
  const status = await (await local(`/api/status`, { headers: { cookie } })).json();
  const chainCheck = status.checks.find((c) => c.name === 'audit chain');
  step('health page: audit chain verified over HTTP', chainCheck?.ok === true, chainCheck?.detail);
  console.log('\n  Restore drill passed.\n');
} catch (e) {
  failed = true;
  console.error(`\n  ${e instanceof Error ? e.message : String(e)}\n`);
} finally {
  await stop();
  rmSync(work, removal);
}
process.exit(failed ? 1 : 0);
