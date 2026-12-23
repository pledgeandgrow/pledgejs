#!/usr/bin/env node
/**
 * Several `pledge dev` at once, as real processes: two apps started at the
 * same moment, the same app twice (a second one must not break the first),
 * the port that used to be the bundler's as the app's, and a configured
 * bundler port that is taken.
 *
 *   PLEDGEPACK_BINARY=… node scripts/dev-ports-e2e.mjs [--keep]
 */
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { cleanup, E2eFailure, fail, requireBuiltWorkspace, scaffoldStarter } from './starter-fixture.mjs';

const keep = process.argv.includes('--keep');
const PORT = Number(process.env.DEV_PORTS_E2E_PORT ?? 4220);
const running = [];

function dev(dir, port) {
  const child = spawn(process.execPath, [join(dir, 'node_modules/pledgestack/dist/bin.js'), 'dev', '--port', String(port), '--hostname', '127.0.0.1'], {
    cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_ENV: 'development', PLEDGE_SANDBOXED: '1', NO_COLOR: '1' },
  });
  const app = { child, base: `http://127.0.0.1:${port}`, log: '' };
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { app.log += d; });
  running.push(app);
  return app;
}

async function get(url) {
  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of a server this script just spawned
  const res = await fetch(url, { headers: { accept: '*/*' }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  return res && { status: res.status, body: await res.text() };
}

/** The page answers, and so does every script it loads through the bundler. */
async function check(name, app) {
  let page = null;
  for (let i = 0; i < 150 && !page; i++) {
    if (app.child.exitCode !== null) fail(`${name} stopped:\n${app.log}`);
    page = await get(`${app.base}/`);
    if (!page) await new Promise((r) => setTimeout(r, 200));
  }
  if (page?.status !== 200) fail(`${name}: GET / gave ${page?.status}\n${app.log}`);
  const scripts = [...page.body.matchAll(/<script[^>]+src="(\/[^"]+)"/g)].map((m) => m[1]);
  if (scripts.length === 0) fail(`${name}: the page loads no script`);
  for (const src of scripts) {
    const res = await get(app.base + src);
    if (res?.status !== 200) fail(`${name}: ${src} gave ${res?.status}\n${app.log}`);
  }
  return Number(/internal port (\d+)/.exec(app.log)?.[1]);
}

async function stop(app) {
  if (app.child.exitCode !== null || app.child.signalCode !== null) return;
  const ended = new Promise((r) => app.child.once('exit', r));
  app.child.kill();
  await ended;
}

const dirs = [];
let exitCode = 1;
try {
  requireBuiltWorkspace();
  dirs.push(await scaffoldStarter('default'), await scaffoldStarter('default'));
  // The starter's home page may send no JavaScript: these must reach the bundler.
  for (const [i, d] of dirs.entries()) writeFileSync(join(d, 'app/page.tsx'), `export const hydration = 'full';\nexport default function Page() { return <h1>app {${i}}</h1>; }`);

  const [a, b] = [dev(dirs[0], PORT), dev(dirs[1], PORT + 1)];
  const ports = await Promise.all([check('the first app', a), check('the second app', b)]);
  if (new Set([...ports, PORT, PORT + 1]).size !== 4) fail(`the bundlers' ports are ${ports.join(', ')}`);
  console.log(`dev-ports-e2e: two apps at once (bundlers on ${ports.join(' and ')})`);

  await stop(b);
  const table = join(dirs[0], '.pledge/dev-route-assets.json');
  const before = readFileSync(table, 'utf8');
  const twin = dev(dirs[0], PORT + 2);
  let gone = 0;
  const watch = setInterval(() => { try { if (readFileSync(table, 'utf8') !== before) gone++; } catch { gone++; } }, 5);
  await check('the same app, a second time', twin);
  clearInterval(watch);
  if (gone > 0) fail('the second start took the route table from the first');
  await check('the first, while the second runs', a);
  writeFileSync(join(dirs[0], 'app/page.tsx'), "export const hydration = 'full';\nexport default function Page() { return <h1>edited</h1>; }");
  for (const [name, app] of [['the first', a], ['the second', twin]]) {
    let ok = false;
    for (let i = 0; i < 50 && !ok; i++) {
      ok = !!(await get(`${app.base}/`))?.body.includes('edited');
      if (!ok) await new Promise((r) => setTimeout(r, 100));
    }
    if (!ok) fail(`${name} does not show an edit\n${app.log}`);
  }
  await stop(twin);
  await check('the first, after the second stopped', a);
  await stop(a);
  console.log('dev-ports-e2e: the same app twice; both follow edits, the first goes on');

  const old = dev(dirs[1], 3001);
  if ((await check('the app on port 3001', old)) === 3001) fail('the bundler has the port of the app');
  await stop(old);
  console.log('dev-ports-e2e: pledge dev --port 3001');

  const taken = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => taken.once('listening', r));
  const { port } = taken.address();
  writeFileSync(join(dirs[1], 'pledge.config.ts'), `import { defineConfig } from 'pledgestack/config';\nexport default defineConfig({ pledgepack: { devServer: { port: ${port} } } });\n`);
  const refused = dev(dirs[1], PORT + 3);
  const code = await Promise.race([new Promise((r) => refused.child.once('exit', r)), new Promise((r) => setTimeout(() => r('still running'), 20_000))]);
  if (code !== 1 || !refused.log.includes(`Port ${port} on 127.0.0.1 is already in use`) || !refused.log.includes('pledgepack.devServer.port')) fail(`a taken configured port: exit ${code}\n${refused.log}`);
  if (await get(`${refused.base}/`)) fail('the app answers without its bundler');
  await new Promise((r) => taken.close(r));
  const kept = dev(dirs[1], PORT + 3);
  if ((await check('the configured port, free again', kept)) !== port) fail('the configured port is not used');
  await stop(kept);
  console.log('dev-ports-e2e: a configured port is used, or named when it is taken');

  console.log('\ndev-ports-e2e: OK');
  exitCode = 0;
} catch (e) {
  console.error(`\ndev-ports-e2e: FAIL — ${e instanceof E2eFailure ? e.message : e?.stack ?? e}`);
} finally {
  for (const app of running) await stop(app);
  for (const d of dirs) cleanup(d, keep);
}
process.exit(exitCode);
