#!/usr/bin/env node
/**
 * Mutation testing for the security-critical auth and session code
 * (ROADMAP-2 goal 192). Stryker is not a dependency of this repo, so this is
 * a small, dependency-free equivalent: it applies one mutation at a time to
 * the source (flipped comparisons and equality, swapped boolean operators,
 * dropped negations, inverted boolean returns), runs the tests that guard
 * that module, and counts the mutant as killed when a test fails. The
 * mutation score (killed / total) must reach the floor below.
 *
 *   node scripts/mutation-check.mjs              # every target, enforce the floor
 *   node scripts/mutation-check.mjs --list       # list the mutants, run nothing
 *   node scripts/mutation-check.mjs --only csrf  # one target (no floor check)
 *   node scripts/mutation-check.mjs --sample 20  # every Nth mutant (smoke; no floor check)
 *
 * Sources are restored after every mutant (and on Ctrl-C). Survivors are
 * printed with file:line so a missing test is easy to add.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Minimum mutation score (%) across all targets. A ratchet: raise it, never lower it. */
export const MIN_SCORE = 90;

/** Modules under test, the line range to mutate (1-based, inclusive) and the tests that guard them. */
export const TARGETS = [
  { name: 'csrf', file: 'packages/auth/src/csrf.ts', tests: ['packages/auth/src/csrf.test.ts', 'packages/auth/src/auth-boundaries.test.ts'] },
  { name: 'open-redirect', file: 'packages/auth/src/open-redirect.ts', tests: ['packages/auth/src/open-redirect.test.ts', 'packages/auth/src/auth-boundaries.test.ts'] },
  { name: 'step-up', file: 'packages/auth/src/step-up.ts', tests: ['packages/auth/src/step-up.test.ts', 'packages/auth/src/auth-boundaries.test.ts'] },
  {
    name: 'session',
    file: 'packages/auth/src/index.ts',
    from: /^export class SessionManager\b/m,
    to: /^export async function hashPassword\b/m,
    tests: ['packages/auth/src/session.test.ts', 'packages/auth/src/rotation.test.ts', 'packages/auth/src/session-factory.test.ts', 'packages/auth/src/step-up.test.ts', 'packages/auth/src/auth-boundaries.test.ts'],
  },
];

/**
 * Mutation operators: [pattern on code, replacement, label]. `??` → `||` is
 * left out on purpose: on option defaults (`x ?? default`) it is almost
 * always an equivalent mutant (no test can tell them apart), which would
 * only add noise to the score.
 */
const OPERATORS = [
  [/===/g, '!==', '=== → !=='],
  [/!==/g, '===', '!== → ==='],
  [/ <= /g, ' < ', '<= → <'],
  [/ >= /g, ' > ', '>= → >'],
  [/ < /g, ' <= ', '< → <='],
  [/ > /g, ' >= ', '> → >='],
  [/&&/g, '||', '&& → ||'],
  [/\|\|/g, '&&', '|| → &&'],
  [/\breturn true\b/g, 'return false', 'return true → false'],
  [/\breturn false\b/g, 'return true', 'return false → true'],
  [/(\(|\s)!(?=[A-Za-z_$(])/g, (m, p) => p, 'drop !'],
];

/** Marks the characters that are code (not comments, strings or template text). */
function codeMask(src) {
  const mask = new Uint8Array(src.length).fill(1);
  let i = 0;
  const blank = (a, b) => { for (let k = a; k < b && k < src.length; k++) mask[k] = 0; };
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      const e = src.indexOf('\n', i);
      const end = e < 0 ? src.length : e;
      blank(i, end);
      i = end;
    } else if (c === '/' && n === '*') {
      const e = src.indexOf('*/', i + 2);
      const end = e < 0 ? src.length : e + 2;
      blank(i, end);
      i = end;
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      blank(i, j + 1);
      i = j + 1;
    } else {
      i++;
    }
  }
  return mask;
}

function lineOf(src, index) {
  let line = 1;
  for (let k = 0; k < index; k++) if (src.charCodeAt(k) === 10) line++;
  return line;
}

/** Every single-site mutant of a target. */
export function mutantsOf(target) {
  const src = readFileSync(join(ROOT, target.file), 'utf8');
  const start = target.from ? src.search(target.from) : 0;
  const endIdx = target.to ? src.search(target.to) : src.length;
  if (start < 0 || endIdx < 0) throw new Error(`${target.name}: range markers not found in ${target.file}`);
  const mask = codeMask(src);
  const out = [];
  for (const [re, rep, label] of OPERATORS) {
    for (const m of src.matchAll(re)) {
      const at = m.index;
      if (at < start || at >= endIdx || !mask[at] || !mask[at + m[0].length - 1]) continue;
      // Skip type-level angle brackets and arrows: only mutate spaced comparisons.
      const replacement = typeof rep === 'function' ? rep(...m) : rep;
      const lineStart = src.lastIndexOf('\n', at) + 1;
      const lineText = src.slice(lineStart, src.indexOf('\n', at) < 0 ? src.length : src.indexOf('\n', at)).trim();
      if (/^(import|export\s+(type|interface)|type |interface )/.test(lineText)) continue;
      out.push({
        target: target.name,
        file: target.file,
        line: lineOf(src, at),
        label,
        code: lineText.slice(0, 120),
        apply: () => src.slice(0, at) + replacement + src.slice(at + m[0].length),
      });
    }
  }
  return { src, mutants: out.sort((a, b) => a.line - b.line) };
}

function runTests(tests) {
  const r = spawnSync(process.execPath, [join(ROOT, 'node_modules/vitest/vitest.mjs'), 'run', '--bail', '1', '--reporter', 'dot', ...tests], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  return { passed: r.status === 0, timedOut: r.error?.code === 'ETIMEDOUT' };
}

async function main() {
  const args = process.argv.slice(2);
  const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
  const sample = args.includes('--sample') ? Number(args[args.indexOf('--sample') + 1]) : 1;
  const listOnly = args.includes('--list');
  const targets = TARGETS.filter((t) => !only || t.name === only);
  if (!targets.length) throw new Error(`unknown target ${only}`);

  const originals = new Map();
  const restoreAll = () => { for (const [file, src] of originals) writeFileSync(join(ROOT, file), src); };
  process.on('SIGINT', () => { restoreAll(); process.exit(130); });

  // The unmutated suite must pass, or every mutant would look killed.
  for (const t of targets) {
    if (listOnly) break;
    if (!runTests(t.tests).passed) throw new Error(`${t.name}: the tests fail without any mutation — fix them first`);
  }

  let total = 0;
  let killed = 0;
  const survivors = [];
  for (const t of targets) {
    const { src, mutants } = mutantsOf(t);
    const picked = mutants.filter((_, i) => i % sample === 0);
    console.log(`\n${t.name} (${t.file}): ${picked.length} mutant(s)`);
    if (listOnly) {
      for (const m of picked) console.log(`  ${m.file}:${m.line}  ${m.label}  ${m.code}`);
      continue;
    }
    originals.set(t.file, src);
    let tk = 0;
    try {
      for (const m of picked) {
        writeFileSync(join(ROOT, t.file), m.apply());
        const r = runTests(t.tests);
        total++;
        if (!r.passed) { killed++; tk++; process.stdout.write('.'); } else { survivors.push(m); process.stdout.write('S'); }
      }
    } finally {
      writeFileSync(join(ROOT, t.file), src);
    }
    console.log(`\n  ${t.name}: ${tk}/${picked.length} killed (${picked.length ? ((100 * tk) / picked.length).toFixed(1) : '100.0'}%)`);
  }
  if (listOnly) return 0;

  const score = total ? (100 * killed) / total : 100;
  if (survivors.length) {
    console.log('\nSurvivors (a test that fails on these would kill them):');
    for (const s of survivors) console.log(`  ${s.file}:${s.line}  ${s.label}  ${s.code}`);
  }
  console.log(`\nMutation score: ${score.toFixed(1)}% (${killed}/${total} killed), minimum ${MIN_SCORE}%`);
  if (only || sample > 1) {
    console.log('(partial run: the minimum is enforced only on a full run)');
    return 0;
  }
  if (score < MIN_SCORE) {
    console.error(`✗ mutation score ${score.toFixed(1)}% is below the minimum ${MIN_SCORE}%`);
    return 1;
  }
  console.log('✓ mutation score meets the minimum');
  return 0;
}

if (import.meta.url === `file://${process.argv[1]?.replaceAll('\\', '/').replace(/^(?=[A-Za-z]:)/, '/')}` || process.argv[1]?.endsWith('mutation-check.mjs')) {
  main().then((code) => process.exit(code), (err) => {
    console.error(`✗ ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
}
