#!/usr/bin/env node
/**
 * PJ-95 — per-package coverage floors for the security-critical packages.
 *
 * vitest's own `coverage.thresholds` glob keys evaluate per-FILE when
 * `perFile` is on (far too strict — every file would need the floor), so
 * aggregate per-package floors are enforced here instead: read
 * coverage/coverage-summary.json (produced by `pnpm test:coverage` via the
 * json-summary reporter), roll the files up per package, and assert the
 * floor. Floors are a ratchet — set just below the level measured at
 * adoption (server 60/57/63/62, auth 57/51/48/60, api 74/66/65/76). Raise
 * them as coverage improves; never lower them to make a change pass.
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
  'packages/server/src/': { statements: 58, branches: 55, functions: 60, lines: 60 },
  'packages/auth/src/': { statements: 55, branches: 50, functions: 46, lines: 58 },
  'packages/api/src/': { statements: 72, branches: 64, functions: 63, lines: 74 },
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
