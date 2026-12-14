#!/usr/bin/env node
/**
 * ROADMAP-2 goal 117: dev startup time of the default template, as a metric
 * with a failing threshold.
 *
 *   PLEDGEPACK_BINARY=<pledge> node scripts/dev-startup.mjs [--runs 3] [--port 4192] [--budget 1500] [--keep]
 *
 * Scaffolds `templates/default` from the workspace (no install, no network —
 * scripts/starter-fixture.mjs), then starts `pledge dev` `--runs` times and
 * measures, for each run, the wall time from spawning the CLI to the first
 * `200 text/html` answer for `/` (the page rendered by the dev server, not
 * just an open port). The metric is the median run; it fails (exit 1) above
 * the budget (`--budget` / DEV_STARTUP_BUDGET_MS, default 1500 ms).
 *
 * Prints `dev-startup-ms=<median>` and, on CI, appends it to
 * $GITHUB_STEP_SUMMARY and $GITHUB_OUTPUT so the job tracks it.
 * Needs `pnpm build:packages`.
 */
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanup, requireBuiltWorkspace, scaffoldStarter } from './starter-fixture.mjs';

export const DEFAULT_BUDGET_MS = 1500;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function killTree(child) {
  if (child.exitCode !== null) return;
  if (process.platform === 'win32') {
    await new Promise((res) => {
      const tk = spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { stdio: 'ignore' });
      tk.on('close', res);
      tk.on('error', res);
    });
  } else {
    // `pledge dev` spawns the pledgepack binary; kill the whole process
    // group (the child leads it: detached) so no pledge process outlives the
    // run, holding the bundler port and writing into the scaffold.
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
  if (child.exitCode === null) await new Promise((r) => child.once('exit', r));
}

/** Spawns `pledge dev` and returns the ms until `/` answers 200 text/html. */
export async function measureDevStartup(dir, port, { timeoutMs = 60_000 } = {}) {
  const started = performance.now();
  const child = spawn(process.execPath, [join(dir, 'node_modules/pledgestack/dist/bin.js'), 'dev', '--port', String(port), '--hostname', '127.0.0.1'], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PLEDGE_SANDBOXED: '1', NO_COLOR: '1' },
    detached: process.platform !== 'win32',
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  try {
    while (performance.now() - started < timeoutMs) {
      if (child.exitCode !== null) throw new Error(`pledge dev exited ${child.exitCode}:\n${log.slice(-3000)}`);
      // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
      const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(10_000) }).catch((e) => { if (process.env.DEV_STARTUP_DEBUG) console.log(String(e.cause ?? e)); return null; });
      if (res && res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/html')) {
        const ms = performance.now() - started;
        await res.arrayBuffer();
        return Math.round(ms);
      }
      if (process.env.DEV_STARTUP_DEBUG) console.log(Math.round(performance.now() - started), res ? `${res.status} ${res.headers.get("content-type")}` : "no answer");
      if (res) await res.arrayBuffer().catch(() => {});
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`pledge dev did not serve / within ${timeoutMs} ms:\n${log.slice(-3000)}`);
  } finally {
    await killTree(child);
  }
}

export function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

async function main() {
  requireBuiltWorkspace();
  const runs = Math.max(1, Number(arg('runs', '3')));
  const port = Number(arg('port', process.env.DEV_STARTUP_PORT ?? '4192'));
  const budget = Number(arg('budget', process.env.DEV_STARTUP_BUDGET_MS ?? String(DEFAULT_BUDGET_MS)));
  const dir = await scaffoldStarter('default');
  try {
    const times = [];
    for (let i = 0; i < runs; i++) {
      const ms = await measureDevStartup(dir, port);
      times.push(ms);
      console.log(`run ${i + 1}/${runs}: pledge dev served / in ${ms} ms`);
    }
    const m = median(times);
    const line = `dev-startup-ms=${m}`;
    console.log(`${line} (median of ${runs}; budget ${budget} ms; runs ${times.join(', ')})`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Dev startup (default template)\n\n| median | budget | runs |\n|---|---|---|\n| ${m} ms | ${budget} ms | ${times.join(', ')} ms |\n`);
    }
    if (m > budget) {
      console.error(`FAIL: dev startup ${m} ms is over the ${budget} ms budget (ROADMAP-2 goal 117)`);
      process.exitCode = 1;
    } else {
      console.log(`OK: dev startup within the ${budget} ms budget`);
    }
  } finally {
    cleanup(dir, process.argv.includes('--keep'));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    console.error(e.message ?? e);
    process.exit(1);
  });
}
