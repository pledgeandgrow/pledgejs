#!/usr/bin/env node
/**
 * PJ-95 — per-package coverage floors for the security-critical packages.
 *
 * vitest's own `coverage.thresholds` glob keys evaluate per-FILE when
 * `perFile` is on (far too strict — every file would need the floor), so
 * aggregate per-package floors are enforced here instead: read
 * coverage/coverage-summary.json (produced by `pnpm test:coverage` via the
 * json-summary reporter), roll the files up per package, and assert the
 * floor. Floors are a ratchet — set one point below the level measured by
 * `npx vitest run --coverage` (statements/branches/functions/lines) on
 * 2026-12-11 (ROADMAP goal 95): server 63.66/59.42/66.07/65.89,
 * auth 56.49/51.02/47.94/59.26, api 73.99/66.27/65.19/76.02,
 * client 22.97/23.35/19.39/23.57. Re-measured 2026-12-12 (Windows, full
 * suite): server 70.77/65.23/72.75/73.05, auth 63.25/58.83/55.24/65.81,
 * client 28.45/30.23/23.37/28.88; server/auth/client floors raised to two
 * points below (cross-OS margin). Raise them as coverage improves (target:
 * 70% lines on server, auth, client); never lower them to make a change pass.
 *
 * ROADMAP-2 goal 191 (80% lines): kit and secret measured 2026-12-12 at
 * 91.81/84.15/93.49/95.54 and 100/90.62/100/100 (.ts files, as above).
 *
 * Re-measured 2026-12-15 after the coverage pass (Windows, full suite):
 * server 84.57/77.92/89.46/86.98, auth 86.00/79.78/88.10/88.85, client
 * 91.78/81.98/88.61/94.70. Goal 95 (70% lines) and goal 191 (80% lines on
 * server and auth) are met; floors are two points below.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const summaryPath = join(root, 'coverage', 'coverage-summary.json');

if (!existsSync(summaryPath)) {
  console.error(`coverage summary not found at ${summaryPath} — run \`pnpm test:coverage\` first`);
  process.exit(1);
}

const FLOORS = {
  'packages/server/src/': { statements: 82, branches: 75, functions: 87, lines: 84 },
  'packages/auth/src/': { statements: 84, branches: 77, functions: 86, lines: 86 },
  'packages/api/src/': { statements: 72, branches: 65, functions: 64, lines: 75 },
  'packages/client/src/': { statements: 89, branches: 79, functions: 86, lines: 92 },
  'packages/kit/src/': { statements: 90, branches: 83, functions: 92, lines: 94 },
  'packages/secret/src/': { statements: 99, branches: 89, functions: 99, lines: 99 },
};

const summary = JSON.parse(readFileSync(summaryPath, 'utf-8'));
let failures = 0;

for (const [prefix, floor] of Object.entries(FLOORS)) {
  const totals = { statements: [0, 0], branches: [0, 0], functions: [0, 0], lines: [0, 0] };
  for (const [file, m] of Object.entries(summary)) {
    if (file === 'total' || !file.replaceAll('\\', '/').includes(prefix)) continue;
    totals.statements[0] += m.statements.covered; totals.statements[1] += m.statements.total;
    totals.branches[0] += m.branches.covered; totals.branches[1] += m.branches.total;
    totals.functions[0] += m.functions.covered; totals.functions[1] += m.functions.total;
    totals.lines[0] += m.lines.covered; totals.lines[1] += m.lines.total;
  }
  const name = prefix.split('/')[1];
  if (totals.statements[1] === 0) {
    console.error(`  ✗ ${name}: no coverage data — expected files under ${prefix}`);
    failures++;
    continue;
  }
  for (const metric of ['statements', 'branches', 'functions', 'lines']) {
    const [cov, tot] = totals[metric];
    const pct = (cov / tot) * 100;
    if (pct < floor[metric]) {
      console.error(`  ✗ ${name} ${metric}: ${pct.toFixed(2)}% < floor ${floor[metric]}%`);
      failures++;
    }
  }
  const pct = (totals.statements[0] / totals.statements[1]) * 100;
  console.log(`  ${name}: ${pct.toFixed(2)}% statements (floor ${floor.statements}%)`);
}

if (failures > 0) {
  console.error(`\n${failures} coverage floor(s) breached — floors are a ratchet, raise coverage rather than lowering them`);
  process.exit(1);
}
console.log('\n✓ all per-package coverage floors met');
