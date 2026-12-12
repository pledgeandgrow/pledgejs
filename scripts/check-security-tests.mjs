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
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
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
const allTestPaths = [];
let corpusCount = 0;
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) walk(p);
    } else if (/\.test\.tsx?$/.test(entry.name)) {
      testFiles.add(entry.name);
      allTestPaths.push(relative(root, p).replace(/\\/g, '/'));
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

// ── ROADMAP-2 goal 158: the security regression corpus in SECURITY.md ──
// Each `SR-NNN` entry names a test file and a test title; the file must
// exist and contain that test. Every security fix test file must be listed.
const corpusProblems = checkCorpus();
for (const p of corpusProblems) console.error(`  x ${p}`);

if (failures > 0 || corpusProblems.length > 0) {
  if (failures > 0) console.error(`\n${failures} implemented goal(s) lack a named, existing regression test`);
  if (corpusProblems.length > 0) console.error(`\n${corpusProblems.length} problem(s) in the SECURITY.md regression corpus`);
  process.exit(1);
}
console.log(`✓ ${checked} implemented goals name an existing regression test; ${exempt} audit/doc goals carry the exemption marker`);
console.log(`✓ regression corpus: ${corpusCount} SECURITY.md entries, each names an existing test`);

function checkCorpus() {
  const problems = [];
  // PLEDGE_SECURITY_MD points at another copy (the checker's own test mutates one).
  const md = readFileSync(process.env.PLEDGE_SECURITY_MD || join(root, 'SECURITY.md'), 'utf-8').replace(/\r\n/g, '\n');
  const start = md.indexOf('## Security regression corpus');
  if (start === -1) return ['SECURITY.md: "## Security regression corpus" section not found'];
  const rest = md.slice(start + 3);
  const end = rest.search(/\n## /);
  const section = end === -1 ? rest : rest.slice(0, end);
  const entryRe = /^- \*\*SR-(\d{3})\*\* `([a-z0-9-]+)` — (.+?) Test: `([^`]+)` › "(.+)"$/;
  const lines = section.split('\n').filter((l) => l.startsWith('- '));
  const listedFiles = new Set();
  let expected = 1;
  let n = 0;
  for (const line of lines) {
    const e = entryRe.exec(line);
    if (!e) {
      problems.push(`SECURITY.md corpus: malformed entry: ${line.slice(0, 80)}`);
      continue;
    }
    n++;
    const [, id, , , file, title] = e;
    if (Number(id) !== expected) problems.push(`SECURITY.md corpus: SR-${id} out of order (expected SR-${String(expected).padStart(3, '0')})`);
    expected = Number(id) + 1;
    let src;
    try {
      src = readFileSync(join(root, file), 'utf-8');
    } catch {
      problems.push(`SR-${id}: ${file} does not exist`);
      continue;
    }
    listedFiles.add(file);
    const quoted = [`'${title}'`, `"${title}"`, `\`${title}\``, `'${title.replace(/'/g, "\\'")}'`];
    if (!quoted.some((q) => src.includes(q))) problems.push(`SR-${id}: ${file} has no test named "${title}"`);
  }
  if (n === 0) problems.push('SECURITY.md corpus has no entries');
  corpusCount = n;
  // Every security-fix test file is part of the corpus.
  const fixFile = /(?:security|ssrf|saml|crypto|privacy|robustness|injection)-fix(?:es)?\.test\.tsx?$|hardening\.test\.tsx?$/;
  for (const f of allTestPaths) {
    if (fixFile.test(f) && !listedFiles.has(f)) problems.push(`${f} holds security fix tests but no SECURITY.md corpus entry names it`);
  }
  return problems;
}
