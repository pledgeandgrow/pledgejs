#!/usr/bin/env node
/**
 * Runs the built console with `pledge start` and the variables from `.env`
 * (or the test values in `.env.example`):
 *
 *   node scripts/serve.mjs [--port 4310] [--fresh] [--db data/e2e.sqlite]
 *
 * `--fresh` deletes the database first (the e2e suite starts from the
 * seed). Signals are forwarded so `pledge start` drains and runs its
 * shutdown hooks.
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { APP_ROOT, loadAppEnv } from './env.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const port = arg('--port', '4310');
const { env: fileEnv } = loadAppEnv();
const db = arg('--db', process.env.OPS_DB_PATH ?? fileEnv.OPS_DB_PATH ?? 'data/ops.sqlite');
if (process.argv.includes('--fresh')) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(APP_ROOT, `${db}${suffix}`), { force: true });
}
const child = spawn(process.execPath, [join(APP_ROOT, 'node_modules/pledgestack/dist/bin.js'), 'start', '--port', port, '--hostname', '127.0.0.1'], {
  cwd: APP_ROOT,
  stdio: 'inherit',
  env: { ...fileEnv, ...process.env, OPS_DB_PATH: db, NODE_ENV: 'production' },
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
