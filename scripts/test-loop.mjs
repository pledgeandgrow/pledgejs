#!/usr/bin/env node
/**
 * ROADMAP-2 goal 124: the fast test loop, with slow tests isolated.
 *
 *   node scripts/test-loop.mjs                 `pnpm test`: every test file except the slow ones
 *   node scripts/test-loop.mjs --slow          `pnpm test:slow`: only the slow ones
 *   node scripts/test-loop.mjs --budget 60000  fail when the run's wall time is over the budget
 *
 * The slow files are listed in test/slow-tests.json (each over SLOW_FILE_MS
 * on its own, with the reason). The fast run also fails when a file that is
 * not listed takes longer than SLOW_FILE_MS, so a new slow test is isolated
 * (or made fast) instead of quietly stretching the loop. `pnpm test:coverage`
 * and the CI `test` job still run every file.
 *
 * CI runners differ in speed by about 1.5x, so a fixed budget failed at
 * random. With TEST_LOOP_BUILD_MS (how long `pnpm build:packages` took just
 * before, on the same machine) the budget grows by the same factor: see
 * scaledBudget().
 *
 * Prints `test-duration-ms=<wall>` and appends it to $GITHUB_OUTPUT /
 * $GITHUB_STEP_SUMMARY on CI. Extra arguments are passed to vitest.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** A test file slower than this (its own duration) belongs in the slow set. */
export const SLOW_FILE_MS = 5000;
/** The goal's budget for `pnpm test` on a CI runner. */
export const DEFAULT_BUDGET_MS = 60_000;

/**
 * `pnpm build:packages` on a normal CI runner. Measured 2026-12-22 over 42 CI
 * runs: 28 to 38 s on normal runners, 42 to 50 s on slow ones, and the fast
 * loop took a steady 1.6 to 1.8 times the build on both.
 */
export const REFERENCE_BUILD_MS = 35_000;
/** The most a slow runner can stretch the budget, whatever the build took. */
export const MAX_BUDGET_SCALE = 1.5;

/**
 * The budget for this machine: `budget` on a normal or faster runner, more in
 * proportion on a slower one, capped at MAX_BUDGET_SCALE. Never less than
 * `budget`. Without a usable build time the budget is unchanged.
 */
export function scaledBudget(budget, buildMs) {
  if (!Number.isFinite(buildMs) || buildMs <= 0) return budget;
  const scale = Math.min(MAX_BUDGET_SCALE, Math.max(1, buildMs / REFERENCE_BUILD_MS));
  return Math.round(budget * scale);
}

/** The isolated slow test files (repo-relative, forward slashes). */
export function slowTests() {
  const list = JSON.parse(readFileSync(join(ROOT, 'test', 'slow-tests.json'), 'utf8'));
  return list.files.map((f) => f.file);
}

/** Vitest arguments for the fast run (exclude the slow files) or the slow run (only them). */
export function vitestArgs({ slow = false, extra = [], jsonPath } = {}) {
  const files = slowTests();
  const base = slow
    ? ['run', ...files, ...extra]
    : ['run', ...files.flatMap((f) => ['--exclude', f]), ...extra];
  // Limit concurrency so jsdom environments don't exhaust memory on CI.
  // Vitest defaults to one worker per CPU; cap at 4 to keep jsdom setup
  // (~96 s summed across files) from dominating the run.
  const workers = Math.min(4, Math.max(1, Math.floor(require('node:os').cpus().length / 2)));
  return [
    ...base,
    '--maxWorkers',
    String(workers),
    '--no-file-parallelism',
    '--sequence.shuffle=false',
    '--reporter=default',
    '--reporter=json',
    `--outputFile.json=${jsonPath}`,
  ];
}

/** Files of a vitest JSON report that took longer than `limitMs`. */
export function overLimit(report, limitMs = SLOW_FILE_MS) {
  return report.testResults
    .map((r) => ({ file: relative(ROOT, r.name).split('\\').join('/'), ms: Math.round(r.endTime - r.startTime) }))
    .filter((r) => r.ms > limitMs)
    .sort((a, b) => b.ms - a.ms);
}

function main() {
  const argv = process.argv.slice(2);
  const slow = argv.includes('--slow');
  const bi = argv.indexOf('--budget');
  const baseBudget = bi >= 0 ? Number(argv[bi + 1]) : Number(process.env.TEST_DURATION_BUDGET_MS ?? 0);
  const buildMs = Number(process.env.TEST_LOOP_BUILD_MS || NaN);
  const budget = scaledBudget(baseBudget, buildMs);
  const extra = argv.filter((a, i) => a !== '--slow' && a !== '--budget' && (bi < 0 || i !== bi + 1));

  const tmp = mkdtempSync(join(tmpdir(), 'pledge-test-loop-'));
  const json = join(tmp, 'vitest.json');
  const vitest = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
  const started = performance.now();
  const r = spawnSync(process.execPath, [vitest, ...vitestArgs({ slow, extra, jsonPath: json })], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  const wall = Math.round(performance.now() - started);
  let failed = r.status !== 0;
  const label = slow ? 'slow' : 'fast';
  const line = `test-duration-ms=${wall}`;
  console.log(`\n${line} (${label} set${budget ? `, budget ${budget} ms` : ''})`);
  if (budget !== baseBudget) {
    console.log(`Slow machine: the package build took ${buildMs} ms (normal: ${REFERENCE_BUILD_MS} ms), so the ${baseBudget} ms budget is ${budget} ms here.`);
  }
  if (process.env.GITHUB_OUTPUT && !slow) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Test duration (${label} set)\n\n| wall | budget |\n|---|---|\n| ${wall} ms | ${budget || '—'} ms |\n`);
  }
  if (!slow) {
    let report = null;
    try {
      report = JSON.parse(readFileSync(json, 'utf8'));
    } catch {
      // vitest failed before writing the report; its own exit code says why.
    }
    if (report) {
      const tooSlow = overLimit(report);
      if (tooSlow.length) {
        failed = true;
        console.error(`FAIL: test files over ${SLOW_FILE_MS} ms outside the slow set — make them faster or add them to test/slow-tests.json:`);
        for (const t of tooSlow) console.error(`  ${t.ms} ms  ${t.file}`);
      }
    }
  }
  if (budget && wall > budget) {
    failed = true;
    console.error(`FAIL: the ${label} test run took ${wall} ms, over the ${budget} ms budget (ROADMAP-2 goal 124)`);
  }
  rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
