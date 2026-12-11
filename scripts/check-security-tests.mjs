#!/usr/bin/env node
/**
 * PJ-98 — named regression test per SECURITY-100 goal.
 *
 * Same rule as pledgepack's: every implemented (`[x]`) goal in
 * docs/SECURITY-100.md must name at least one `*.test.ts` file that exists
 * in the repo, so each hardening lands with an adversarial test and the
 * doc is machine-checkable. `[~]` (partial) and `[ ]` (open) goals are
 * exempt — partials get their test when they land.
 *
 * Run: node scripts/check-security-tests.mjs
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const doc = readFileSync(join(root, 'docs', 'SECURITY-100.md'), 'utf-8');

// A goal entry runs from `NN. [` to the next `NN. [` or `## ` header.
const goalRe = /^(\d+)\. \[([x ~])\]\s+\*\*(.+?)\*\*/gm;
const entries = [];
let m;
while ((m = goalRe.exec(doc)) !== null) {
  const rest = doc.slice(m.index + m[0].length);
  const next = rest.search(/\n\d+\. \[|\n## /);
  const body = next === -1 ? rest : rest.slice(0, next);
  entries.push({ n: +m[1], state: m[2], title: m[3], body });
}

// Index every test file once.
const testFiles = new Set();
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) walk(p);
    } else if (/\.test\.tsx?$/.test(entry.name)) {
      testFiles.add(entry.name);
    }
  }
}
walk(join(root, 'packages'));

// Audit- or process-only goals genuinely can't carry a unit test — they
// must instead carry an explicit marker so a bare `[x]` can't sneak past.
const EXEMPT = /— audit\b|— documented|— contract|verification:/;

let failures = 0;
let checked = 0;
let exempt = 0;
for (const g of entries) {
  if (g.state !== 'x') continue;
  if (EXEMPT.test(g.body)) {
    exempt++;
    continue;
  }
  checked++;
  const named = [...g.body.matchAll(/([\w.-]+\.test\.tsx?)/g)].map((x) => x[1]);
  const existing = named.filter((f) => testFiles.has(f));
  if (named.length === 0) {
    console.error(`  x goal ${g.n} (${g.title}) — [x] but names no *.test.ts file`);
    failures++;
  } else if (existing.length === 0) {
    console.error(`  x goal ${g.n} (${g.title}) — names ${named.join(', ')} but none exist`);
    failures++;
  }
}

if (failures > 0) {
  console.error(`\n${failures} implemented goal(s) lack a named, existing regression test`);
  process.exit(1);
}
console.log(`✓ ${checked} implemented goals name an existing regression test; ${exempt} audit/doc goals carry the exemption marker`);
