#!/usr/bin/env node
/**
 * Backup and restore drill (ROADMAP-2 goal 187). Runs on a schedule in CI
 * (.github/workflows/restore-drill.yml) and locally:
 *
 *   pnpm build:packages && node scripts/restore-drill.mjs [--keep]
 *
 * It follows docs/deploy/backups.md end to end on SQLite:
 *   1. seed a "production" database through the app's migrations;
 *   2. take an online, consistent backup (`VACUUM INTO`) while it is in use;
 *   3. encrypt it (AES-256-GCM, key from PLEDGE_BACKUP_KEY or a throwaway
 *      one) and record its SHA-256 next to it;
 *   4. lose the database;
 *   5. restore: verify the checksum, decrypt (authenticated), write it back;
 *   6. smoke-test the restored database: integrity and foreign-key checks,
 *      the migrations table matches the migration files (checksums), row
 *      counts and contents match the source, and the app serves it over
 *      HTTP through the framework's Node server (/health, /ready, a route).
 *
 * Exit code 0 only when every step passes. Postgres uses the same steps with
 * `pg_dump -Fc` / `pg_restore` (see the guide).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keep = process.argv.includes('--keep');
const kitDist = join(repoRoot, 'packages', 'kit', 'dist', 'index.js');
// `pledgestack/server` as apps import it (the CLI bundle carries the renderer).
const serverDist = join(repoRoot, 'packages', 'cli', 'dist', 'server.js');
for (const f of [kitDist, serverDist]) {
  if (!existsSync(f)) {
    console.error(`✗ ${f} is missing — run \`pnpm build:packages\` first`);
    process.exit(1);
  }
}
const kit = await import(pathToFileURL(kitDist).href);
const { openSqlite, runMigrations, sql, migrationChecksum } = kit;

const work = mkdtempSync(join(tmpdir(), 'pledge-restore-drill-'));
const steps = [];
function step(name, ok, detail = '') {
  steps.push({ name, ok });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) throw new Error(`restore drill failed at: ${name}`);
}

const MIGRATIONS = [
  { id: '0001_customers', sql: 'CREATE TABLE customers (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);' },
  { id: '0002_orders', sql: 'CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id TEXT NOT NULL REFERENCES customers(id), total_minor INTEGER NOT NULL, currency TEXT NOT NULL);\nCREATE INDEX orders_customer ON orders (customer_id);' },
  { id: '0003_audit', sql: 'CREATE TABLE audit_log (seq INTEGER PRIMARY KEY, action TEXT NOT NULL, target TEXT, hash TEXT NOT NULL);' },
];

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function encrypt(plain, key) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  // Format: "PLB1" | iv(12) | tag(16) | ciphertext
  return Buffer.concat([Buffer.from('PLB1'), iv, c.getAuthTag(), body]);
}

function decrypt(blob, key) {
  if (blob.subarray(0, 4).toString() !== 'PLB1') throw new Error('not a PledgeStack backup (bad magic)');
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(4, 16));
  d.setAuthTag(blob.subarray(16, 32));
  return Buffer.concat([d.update(blob.subarray(32)), d.final()]);
}

function backupKey() {
  const hex = process.env.PLEDGE_BACKUP_KEY;
  if (hex) {
    if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('PLEDGE_BACKUP_KEY must be 64 hex characters (256 bits)');
    return Buffer.from(hex, 'hex');
  }
  return randomBytes(32); // throwaway key: the drill proves the procedure, not a real key
}

async function snapshot(db) {
  return {
    customers: await db.query(sql`SELECT id, email, created_at FROM customers ORDER BY id`),
    orders: await db.query(sql`SELECT id, customer_id, total_minor, currency FROM orders ORDER BY id`),
    audit: await db.query(sql`SELECT seq, action, target, hash FROM audit_log ORDER BY seq`),
  };
}

function get(port, path) {
  return new Promise((res, rej) => {
    const r = request({ host: '127.0.0.1', port, path, agent: false }, (out) => {
      let body = '';
      out.setEncoding('utf8');
      out.on('data', (c) => { body += c; });
      out.on('end', () => res({ status: out.statusCode, body }));
    });
    r.on('error', rej);
    r.end();
  });
}

let exitCode = 0;
try {
  console.log('\nRestore drill (SQLite) — docs/deploy/backups.md\n');
  const prodFile = join(work, 'prod', 'app.sqlite');
  mkdirSync(dirname(prodFile), { recursive: true });

  // 1. Seed production through the migrations.
  const prod = await openSqlite(prodFile);
  const applied = await runMigrations(prod, MIGRATIONS);
  let prev = '0'.repeat(64);
  for (let i = 1; i <= 50; i++) {
    const id = `c${String(i).padStart(3, '0')}`;
    await prod.execute(sql`INSERT INTO customers (id, email, created_at) VALUES (${id}, ${`user${i}@example.test`}, ${new Date(Date.UTC(2026, 0, i)).toISOString()})`);
    for (let j = 0; j < 3; j++) await prod.execute(sql`INSERT INTO orders (customer_id, total_minor, currency) VALUES (${id}, ${i * 100 + j}, ${'EUR'})`);
    prev = sha256(`${prev}|customers.create|${id}`);
    await prod.execute(sql`INSERT INTO audit_log (seq, action, target, hash) VALUES (${i}, ${'customers.create'}, ${id}, ${prev})`);
  }
  step('seed production database', applied.applied.length === MIGRATIONS.length, `${applied.applied.length} migrations, 50 customers, 150 orders, 50 audit rows`);
  const before = await snapshot(prod);

  // 2. Online backup while the database stays open and writable.
  const backupDir = join(work, 'backups');
  mkdirSync(backupDir, { recursive: true });
  const rawBackup = join(backupDir, 'app.sqlite');
  await prod.exec(`VACUUM INTO '${rawBackup.replaceAll("'", "''")}'`);
  // A write after the backup point must NOT be in the backup.
  await prod.execute(sql`INSERT INTO customers (id, email, created_at) VALUES (${'late'}, ${'late@example.test'}, ${'2026-12-12T00:00:00.000Z'})`);
  step('online backup (VACUUM INTO) while in use', existsSync(rawBackup));

  // 3. Encrypt + checksum; the plaintext copy is removed.
  const key = backupKey();
  const blob = encrypt(readFileSync(rawBackup), key);
  const encFile = `${rawBackup}.enc`;
  writeFileSync(encFile, blob);
  writeFileSync(`${encFile}.sha256`, `${sha256(blob)}  app.sqlite.enc\n`);
  rmSync(rawBackup);
  step('encrypt (AES-256-GCM) and record SHA-256', blob.length > 32, `${blob.length} bytes`);

  // 4. Disaster.
  await prod.close();
  rmSync(dirname(prodFile), { recursive: true, force: true });
  step('lose the production database', !existsSync(prodFile));

  // 5. Restore.
  const stored = readFileSync(encFile);
  const expected = readFileSync(`${encFile}.sha256`, 'utf8').split(/\s+/)[0];
  step('backup checksum verifies', sha256(stored) === expected);
  let tampered = false;
  try {
    const t = Buffer.from(stored);
    t[t.length - 1] ^= 1;
    decrypt(t, key);
  } catch {
    tampered = true;
  }
  step('a tampered backup is refused (authenticated encryption)', tampered);
  const restoredFile = join(work, 'restored', 'app.sqlite');
  mkdirSync(dirname(restoredFile), { recursive: true });
  writeFileSync(restoredFile, decrypt(stored, key));
  step('decrypt and restore', existsSync(restoredFile));

  // 6. Smoke tests on the restored database.
  const restored = await openSqlite(restoredFile);
  const integrity = await restored.query(sql`SELECT integrity_check AS r FROM pragma_integrity_check`);
  step('PRAGMA integrity_check', integrity.length === 1 && integrity[0].r === 'ok');
  const fk = await restored.query(sql`SELECT * FROM pragma_foreign_key_check`);
  step('PRAGMA foreign_key_check', fk.length === 0);
  const migrationRows = await restored.query(sql`SELECT id, checksum FROM pledge_migrations ORDER BY id`);
  const migrationsMatch = migrationRows.length === MIGRATIONS.length && migrationRows.every((r, i) => r.id === MIGRATIONS[i].id && r.checksum === migrationChecksum(MIGRATIONS[i].sql));
  step('migrations table matches the migration files', migrationsMatch);
  const rerun = await runMigrations(restored, MIGRATIONS);
  step('migrations re-run as a no-op', rerun.applied.length === 0 && rerun.skipped.length === MIGRATIONS.length);
  const after = await snapshot(restored);
  step('restored rows equal the backed-up rows', JSON.stringify(after) === JSON.stringify(before), `${after.customers.length} customers, ${after.orders.length} orders`);
  step('writes after the backup point are not in it', !after.customers.some((c) => c.id === 'late'));
  let chain = '0'.repeat(64);
  const chainOk = after.audit.every((r) => (chain = sha256(`${chain}|${r.action}|${r.target}`)) === r.hash);
  step('audit hash chain verifies', chainOk);

  // The app serves the restored database through the framework's Node server.
  const server = await import(pathToFileURL(serverDist).href);
  const appRoot = join(work, 'app');
  const route = 'export async function GET() { return globalThis.__restoreDrill(); }\n';
  for (const d of [join(appRoot, 'app', 'orders'), join(appRoot, '.pledge', 'server', 'orders')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(appRoot, 'package.json'), JSON.stringify({ type: 'module' }));
  writeFileSync(join(appRoot, 'app', 'orders', 'route.ts'), route);
  writeFileSync(join(appRoot, '.pledge', 'server', 'orders', 'route.js'), route);
  globalThis.__restoreDrill = async () => {
    const [row] = await restored.query(sql`SELECT COUNT(*) AS n, SUM(total_minor) AS sum FROM orders`);
    return Response.json({ orders: Number(row.n), sum: Number(row.sum) });
  };
  const srv = server.startNodeServer({
    config: { rootDir: appRoot, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone', rateLimit: false },
    port: 0, hostname: '127.0.0.1', shutdownExit: () => {},
  });
  const port = await new Promise((res) => srv.on('listening', () => res(srv.address().port)));
  try {
    const health = await get(port, '/health');
    const ready = await get(port, '/ready');
    const orders = await get(port, '/orders');
    const expectedSum = before.orders.reduce((s, o) => s + Number(o.total_minor), 0);
    step('app smoke: /health, /ready and a DB-backed route', health.status === 200 && ready.status === 200 && orders.status === 200 && JSON.parse(orders.body).orders === 150 && JSON.parse(orders.body).sum === expectedSum, orders.body);
  } finally {
    await new Promise((res) => srv.close(() => res()));
    await restored.close();
  }
  console.log(`\n✓ restore drill passed (${steps.length} steps)\n`);
} catch (err) {
  console.error(`\n✗ ${err instanceof Error ? err.message : err}\n`);
  exitCode = 1;
} finally {
  if (keep) console.log(`  kept: ${work}`);
  else {
    try {
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      console.log(`  (could not remove ${work}; a handle is still open)`);
    }
  }
}
process.exit(exitCode);
