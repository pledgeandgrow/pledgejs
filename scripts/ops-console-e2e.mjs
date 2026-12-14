#!/usr/bin/env node
/**
 * The ops-console case study (examples/ops-console), end to end:
 *
 *   pnpm build:packages && node scripts/ops-console-e2e.mjs [--skip-browser]
 *
 *  1. `pledge build` in strict mode with pledgepack (PLEDGEPACK_BINARY or
 *     the pledgepack package); every route must report its client JS and
 *     the build must end "all routes within their JS budget";
 *  2. the app's unit tests (vitest, 2 workers);
 *  3. the backup/restore drill against the built server;
 *  4. the Playwright suite in the installed Google Chrome
 *     (`channel: 'chrome'`; no browser is downloaded).
 *
 * Ports 4310 (e2e) and 4311 (drill).
 */
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'examples', 'ops-console');
const node = process.execPath;

function run(label, args, opts = {}) {
  console.log(`\n→ ${label}`);
  const started = Date.now();
  const r = spawnSync(node, args, { cwd: app, encoding: 'utf8', env: { ...process.env, ...opts.env }, stdio: opts.capture ? 'pipe' : 'inherit' });
  if (opts.capture) process.stdout.write(r.stdout + r.stderr);
  if (r.status !== 0) {
    console.error(`✗ ${label} failed (exit ${r.status})`);
    process.exit(1);
  }
  return { out: opts.capture ? r.stdout + r.stderr : '', ms: Date.now() - started };
}

const build = run('pledge build (strict, pledgepack)', [join(app, 'node_modules/pledgestack/dist/bin.js'), 'build'], { capture: true, env: { NODE_ENV: 'production' } });
const plain = build.out.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '');
const routes = [...plain.matchAll(/^\s*([✓✗])\s+(\/\S*)\s+([\d.]+) kB\s*\/\s*([\d.]+) kB/gm)].map((m) => ({ ok: m[1] === '✓', route: m[2], kb: Number(m[3]) }));
const expected = ['/', '/audit', '/customers', '/customers/:id', '/flags', '/login', '/orders', '/orders/:id', '/refunds', '/step-up', '/system'];
const missing = expected.filter((r) => !routes.some((x) => x.route === r));
if (missing.length || routes.some((r) => !r.ok) || !plain.includes('all routes within their JS budget') || !plain.includes('Build complete')) {
  console.error(`✗ JS budget report incomplete or over budget (missing: ${missing.join(', ') || 'none'})`);
  process.exit(1);
}
console.log(`✓ ${routes.length} routes within budget, ${routes.reduce((a, r) => a + r.kb, 0).toFixed(1)} kB client JS in total (build ${build.ms} ms)`);

run('unit tests', [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--maxWorkers=2']);
run('backup/restore drill', [join(app, 'scripts/restore-drill.mjs')]);
if (!process.argv.includes('--skip-browser')) {
  run('Playwright e2e (installed Chrome)', [join(root, 'node_modules/@playwright/test/cli.js'), 'test'], { env: { CI: process.env.CI ?? '' } });
}
console.log('\n✓ ops-console case study passed\n');
