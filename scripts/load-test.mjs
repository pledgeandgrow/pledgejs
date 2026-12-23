#!/usr/bin/env node
/**
 * Load and soak tests for a built starter (ROADMAP-2 goals 196 and 197).
 * k6 and autocannon are not dependencies of this repo, so this is a small
 * Node equivalent: keep-alive HTTP clients at a fixed concurrency against
 * `pledge start`, every latency recorded, and the server's memory sampled
 * after a forced GC through an IPC preload (no change to the app).
 *
 *   node scripts/load-test.mjs                 # load: p99, errors, heap after GC
 *   node scripts/load-test.mjs --soak          # soak: heap growth over time
 *
 * Environment (defaults in brackets):
 *   LOAD_STARTER        starter template [dashboard]
 *   LOAD_PATHS          comma-separated paths [the starter's public pages]
 *   LOAD_CONCURRENCY    parallel connections [8: saturates one server process]
 *   LOAD_DURATION_S     load duration [30]; soak: SOAK_DURATION_S [600]
 *   LOAD_P99_MS         fail when p99 latency exceeds this [250]
 *   LOAD_MAX_HEAP_MB    load: fail when post-GC heap grows more than this [64]
 *   SOAK_MAX_GROWTH_MB  soak: fail when post-GC heap grows more than this
 *                       between the end of warm-up and the end [16]
 *   LOAD_MIN_RATIO      load: fail when pages per second, as a share of plain
 *                       React's on the same machine, fall under this [0: only report]
 *   LOAD_PORT           server port [4206]; plain React uses the next one
 *   LOAD_OUT            write the JSON result here (CI uploads it)
 *
 * Needs `pnpm build:packages` and PLEDGEPACK_BINARY.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildStarter, cleanup, E2eFailure, requireBuiltWorkspace, scaffoldStarter } from './starter-fixture.mjs';

const soak = process.argv.includes('--soak');
const env = process.env;
const STARTER = env.LOAD_STARTER ?? 'dashboard';
const CONCURRENCY = Number(env.LOAD_CONCURRENCY ?? 8);
const DURATION_S = Number(soak ? env.SOAK_DURATION_S ?? 600 : env.LOAD_DURATION_S ?? 30);
const P99_MS = Number(env.LOAD_P99_MS ?? 250);
const MAX_HEAP_MB = Number(env.LOAD_MAX_HEAP_MB ?? 64);
const SOAK_MAX_GROWTH_MB = Number(env.SOAK_MAX_GROWTH_MB ?? 16);
const MIN_RATIO = Number(env.LOAD_MIN_RATIO ?? 0);
const PORT = Number(env.LOAD_PORT ?? 4206);
const DEFAULT_PATHS = {
  default: ['/', '/blog', '/features', '/api/health'],
  dashboard: ['/', '/login', '/api/health'],
  admin: ['/login', '/api/health'],
};

/** Preload run inside the server: reports memory after a full GC on request. */
const PRELOAD = `
const v8 = require('node:v8');
const vm = require('node:vm');
v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');
if (process.send) {
  process.on('message', (m) => {
    if (!m || m.pledgeLoad !== 'mem') return;
    gc(); gc();
    const u = process.memoryUsage();
    process.send({ pledgeLoad: 'mem', id: m.id, heapUsed: u.heapUsed, rss: u.rss, external: u.external });
  });
  process.channel && process.channel.unref && process.channel.unref();
}
`;

/** The least a React server can do: no routes, no protections. The yardstick. */
const PLAIN_REACT = `
const { createServer } = require('node:http');
const { createRequire } = require('node:module');
const app = createRequire(process.argv[2]);
const { createElement: h } = app('react');
const { renderToString } = app('react-dom/server');
const page = () => h('html', null, h('head', null, h('title', null, 'Home')), h('body', null, h('main', null, h('h1', null, 'Hello'),
  ...Array.from({ length: 20 }, (_, i) => h('p', { key: i, className: 'text' }, 'Paragraph ', i)))));
createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html>' + renderToString(page())); }).listen(Number(process.argv[3]), '127.0.0.1');
`;

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/**
 * Pages per second as a share of plain React's. The two take turns, so a
 * machine that slows down slows both, and the median drops a bad turn.
 */
async function compareWithReact(dir, scratch, path) {
  const file = join(scratch, 'plain-react.cjs');
  writeFileSync(file, PLAIN_REACT);
  const react = spawn(process.execPath, [file, join(dir, 'package.json'), String(PORT + 1)], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, NODE_ENV: 'production' } });
  try {
    for (let i = 0; (await get(undefined, '/', PORT + 1)).status !== 200; i++) {
      if (i === 50 || react.exitCode !== null) throw new Error('the plain React server did not start');
      await new Promise((r) => setTimeout(r, 100));
    }
    const turns = [];
    for (let i = 0; i < 6; i++) {
      const rps = {};
      for (const [name, port] of [['ours', PORT], ['react', PORT + 1]]) {
        const t0 = performance.now();
        const run = await drive([path], t0 + 2000, undefined, port);
        rps[name] = run.requests / ((performance.now() - t0) / 1000);
      }
      if (i > 0) turns.push(rps); // the first turn warms both up
    }
    return { path, pages: Math.round(median(turns.map((t) => t.ours))), react: Math.round(median(turns.map((t) => t.react))), ratio: +median(turns.map((t) => t.ours / t.react)).toFixed(3) };
  } finally {
    react.kill();
  }
}

export function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)];
}

/** Least-squares slope of y over x. */
export function slope(points) {
  const n = points.length;
  if (n < 2) return 0;
  const mx = points.reduce((a, p) => a + p[0], 0) / n;
  const my = points.reduce((a, p) => a + p[1], 0) / n;
  let num = 0;
  let den = 0;
  for (const [x, y] of points) { num += (x - mx) * (y - my); den += (x - mx) ** 2; }
  return den ? num / den : 0;
}

/**
 * PLEDGE_SANDBOXED=1: `pledge start` would relaunch itself in the sandbox, and
 * then the process this script talks to (memory after a full GC, over the IPC
 * channel of spawn) is not the one that serves the pages. The sandbox itself
 * is covered by starter-auth-e2e, tutorial-e2e and new-app-check.
 */
function startServer(dir, preloadPath) {
  const child = spawn(process.execPath, ['--require', preloadPath, join(dir, 'node_modules/pledgestack/dist/bin.js'), 'start', '--port', String(PORT), '--hostname', '127.0.0.1'], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, NODE_ENV: 'production', PLEDGE_SECRET: randomBytes(32).toString('hex'), PLEDGE_SANDBOXED: '1', PLEDGE_LOG_LEVEL: 'warn' },
  });
  let log = '';
  child.stdout.on('data', (d) => { log = (log + d).slice(-20_000); });
  child.stderr.on('data', (d) => { log = (log + d).slice(-20_000); });
  let seq = 0;
  const memory = () => new Promise((resolve, reject) => {
    const id = ++seq;
    const t = setTimeout(() => reject(new Error('server did not report memory')), 10_000);
    const on = (m) => {
      if (m?.pledgeLoad === 'mem' && m.id === id) { clearTimeout(t); child.off('message', on); resolve(m); }
    };
    child.on('message', on);
    child.send({ pledgeLoad: 'mem', id });
  });
  return { child, memory, log: () => log };
}

function get(agent, path, port = PORT) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const req = request({ host: '127.0.0.1', port, path, agent, headers: { accept: 'text/html' } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ ms: performance.now() - t0, status: res.statusCode ?? 0 }));
    });
    req.on('error', (e) => resolve({ ms: performance.now() - t0, status: 0, error: e.code ?? e.message }));
    req.setTimeout(10_000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

/** Runs `CONCURRENCY` keep-alive clients over `paths` until `untilMs`. */
async function drive(paths, untilMs, onSecond, port) {
  const agent = new Agent({ keepAlive: true, maxSockets: CONCURRENCY });
  const latencies = [];
  const statuses = {};
  const errors = {};
  let n = 0;
  const workers = Array.from({ length: CONCURRENCY }, async (_, w) => {
    let i = w;
    while (performance.now() < untilMs) {
      const r = await get(agent, paths[i++ % paths.length], port);
      latencies.push(r.ms);
      statuses[r.status] = (statuses[r.status] ?? 0) + 1;
      if (r.error) errors[r.error] = (errors[r.error] ?? 0) + 1;
      n++;
    }
  });
  const ticker = onSecond ? setInterval(() => onSecond(n), 1000) : null;
  await Promise.all(workers);
  if (ticker) clearInterval(ticker);
  agent.destroy();
  latencies.sort((a, b) => a - b);
  return { requests: n, latencies, statuses, errors };
}

async function main() {
  requireBuiltWorkspace();
  const paths = (env.LOAD_PATHS ?? (DEFAULT_PATHS[STARTER] ?? ['/']).join(',')).split(',').map((p) => p.trim()).filter(Boolean);
  console.log(`\n${soak ? 'Soak' : 'Load'} test: ${STARTER} starter, ${CONCURRENCY} connections, ${DURATION_S}s, paths ${paths.join(' ')}\n`);
  const dir = await scaffoldStarter(STARTER);
  const scratch = mkdtempSync(join(tmpdir(), 'pledge-load-'));
  const preload = join(scratch, 'memory-preload.cjs');
  writeFileSync(preload, PRELOAD);
  let server;
  const failures = [];
  const result = { mode: soak ? 'soak' : 'load', starter: STARTER, concurrency: CONCURRENCY, durationS: DURATION_S, paths, node: process.version, platform: process.platform };
  try {
    buildStarter(dir);
    server = startServer(dir, preload);
    for (let i = 0; i < 150; i++) {
      const r = await get(undefined, '/api/health');
      if (r.status === 200) break;
      if (server.child.exitCode !== null || i === 149) throw new E2eFailure(`server did not start:\n${server.log()}`);
      await new Promise((r2) => setTimeout(r2, 200));
    }
    for (const p of paths) {
      const r = await get(undefined, p);
      if (r.status >= 400 || r.status === 0) failures.push(`GET ${p} → ${r.status || r.error} before the test`);
    }
    if (failures.length) throw new E2eFailure(failures.join('\n'));

    // Warm-up: JIT, caches, connection pools.
    const warmS = Math.min(10, Math.max(3, Math.round(DURATION_S / 10)));
    await drive(paths, performance.now() + warmS * 1000);
    const base = await server.memory();
    result.heapStartMb = +(base.heapUsed / 2 ** 20).toFixed(2);
    console.log(`  warm-up ${warmS}s done; heap after GC ${result.heapStartMb} MB, rss ${(base.rss / 2 ** 20).toFixed(1)} MB`);

    const samples = [[0, base.heapUsed / 2 ** 20]];
    const start = performance.now();
    const end = start + DURATION_S * 1000;
    const sampleEvery = soak ? Math.max(5, Math.round(DURATION_S / 40)) : 0;
    let sampling = Promise.resolve();
    let sampler = null;
    if (sampleEvery) {
      sampler = setInterval(() => {
        sampling = sampling.then(async () => {
          const m = await server.memory();
          const t = (performance.now() - start) / 1000;
          samples.push([t, m.heapUsed / 2 ** 20]);
          console.log(`  t=${t.toFixed(0)}s heap after GC ${(m.heapUsed / 2 ** 20).toFixed(2)} MB, rss ${(m.rss / 2 ** 20).toFixed(1)} MB`);
        });
      }, sampleEvery * 1000);
    }
    const run = await drive(paths, end);
    if (sampler) clearInterval(sampler);
    await sampling;
    const last = await server.memory();
    samples.push([(performance.now() - start) / 1000, last.heapUsed / 2 ** 20]);

    const errorsTotal = Object.values(run.errors).reduce((a, b) => a + b, 0);
    const bad = Object.entries(run.statuses).filter(([s]) => Number(s) >= 500 || s === '0').reduce((a, [, c]) => a + c, 0);
    Object.assign(result, {
      requests: run.requests,
      rps: +(run.requests / DURATION_S).toFixed(1),
      p50Ms: +percentile(run.latencies, 50).toFixed(2),
      p95Ms: +percentile(run.latencies, 95).toFixed(2),
      p99Ms: +percentile(run.latencies, 99).toFixed(2),
      maxMs: +(run.latencies.at(-1) ?? 0).toFixed(2),
      statuses: run.statuses,
      errors: run.errors,
      heapEndMb: +(last.heapUsed / 2 ** 20).toFixed(2),
      rssEndMb: +(last.rss / 2 ** 20).toFixed(1),
      heapGrowthMb: +((last.heapUsed - base.heapUsed) / 2 ** 20).toFixed(2),
      heapSlopeMbPerHour: +(slope(samples) * 3600).toFixed(2),
      samples: samples.map(([t, h]) => [+t.toFixed(1), +h.toFixed(2)]),
      thresholds: soak ? { soakMaxGrowthMb: SOAK_MAX_GROWTH_MB } : { p99Ms: P99_MS, maxHeapGrowthMb: MAX_HEAP_MB },
    });

    console.log(`\n  ${run.requests} requests (${result.rps}/s): p50 ${result.p50Ms} ms, p95 ${result.p95Ms} ms, p99 ${result.p99Ms} ms, max ${result.maxMs} ms`);
    console.log(`  statuses ${JSON.stringify(run.statuses)}${errorsTotal ? `, errors ${JSON.stringify(run.errors)}` : ''}`);
    console.log(`  heap after GC: ${result.heapStartMb} → ${result.heapEndMb} MB (${result.heapGrowthMb >= 0 ? '+' : ''}${result.heapGrowthMb} MB; trend ${result.heapSlopeMbPerHour} MB/h)`);

    if (!soak) {
      const speed = result.speed = await compareWithReact(dir, scratch, paths[0]);
      console.log(`  speed: ${speed.pages} pages/s on ${speed.path}, plain React ${speed.react}/s: ${(speed.ratio * 100).toFixed(1)}% of it`);
      if (speed.ratio < MIN_RATIO) failures.push(`${(speed.ratio * 100).toFixed(1)}% of plain React's speed is under the ${(MIN_RATIO * 100).toFixed(1)}% threshold`);
    }

    if (errorsTotal || bad) failures.push(`${errorsTotal} connection error(s) and ${bad} 5xx response(s)`);
    if (!soak && result.p99Ms > P99_MS) failures.push(`p99 ${result.p99Ms} ms is over the ${P99_MS} ms threshold`);
    if (!soak && result.heapGrowthMb > MAX_HEAP_MB) failures.push(`heap grew ${result.heapGrowthMb} MB (threshold ${MAX_HEAP_MB} MB)`);
    if (soak && result.heapGrowthMb > SOAK_MAX_GROWTH_MB) failures.push(`heap grew ${result.heapGrowthMb} MB over the soak (threshold ${SOAK_MAX_GROWTH_MB} MB): a leak`);
    result.ok = failures.length === 0;
    result.failures = failures;
  } finally {
    if (server) {
      server.child.kill();
      if (server.child.exitCode === null) await new Promise((r) => server.child.once('exit', r));
    }
    if (env.LOAD_OUT) writeFileSync(env.LOAD_OUT, `${JSON.stringify(result, null, 2)}\n`);
    cleanup(dir, process.argv.includes('--keep'));
    rmSync(scratch, { recursive: true, force: true });
  }
  if (failures.length) {
    for (const f of failures) console.error(`✗ ${f}`);
    return 1;
  }
  console.log(`\n✓ ${soak ? 'soak' : 'load'} test within thresholds`);
  return 0;
}

main().then((code) => process.exit(code), (err) => {
  console.error(`✗ ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
