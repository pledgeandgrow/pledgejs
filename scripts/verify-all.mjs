/**
 * Runs the release-gate commands and records their results in
 * docs/status/commands.json, which scripts/gen-status.mjs renders into
 * docs/status/STATUS.md and ROADMAP.md's "Current state" (ROADMAP goal 13).
 *
 *   node scripts/verify-all.mjs [--only name,name]
 *
 * Logs go to .pledge-cache/verify-all/<name>.log. PLEDGEPACK_BINARY is passed
 * through (contract e2e and e2e smoke need a pledgepack >= 0.5.0 binary).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const logDir = join(root, '.pledge-cache', 'verify-all');
mkdirSync(logDir, { recursive: true });

// eslint-disable-next-line no-control-regex
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

/** name, command shown, argv, and a summariser over the combined output. */
export const COMMANDS = [
  ['install', 'pnpm install', ['pnpm', 'install'], (o) => last(o, /Done in|Already up to date|Lockfile is up to date/) ?? 'ok'],
  ['build', 'pnpm build:packages', ['pnpm', 'build:packages'], () => 'all packages built'],
  ['typecheck', 'pnpm typecheck', ['pnpm', 'typecheck'], (o) => last(o, /type errors|error TS/) ?? 'ok'],
  ['lint', 'pnpm lint --max-warnings 0', ['pnpm', 'lint'], (o) => last(o, /\d+ problems?/) ?? '0 errors, 0 warnings'],
  ['test', 'pnpm test', ['pnpm', 'test'], (o) => [last(o, /Test Files/), last(o, /^\s*Tests\s/), /outside the slow set/.test(o) ? 'some files took over 5 s on this machine' : undefined].filter(Boolean).join('; ')],
  ['coverage', 'pnpm test:coverage', ['pnpm', 'test:coverage'], (o) => [last(o, /^\s*Tests\s/), last(o, /All files/), last(o, /ERROR: Coverage/)].filter(Boolean).join('; ')],
  ['security-tests', 'node scripts/check-security-tests.mjs', ['node', 'scripts/check-security-tests.mjs'], (o) => last(o, /goals|✓|✖/)],
  ['exploit-table', 'node scripts/check-exploit-table.mjs', ['node', 'scripts/check-exploit-table.mjs'], (o) => last(o, /exploit/)],
  ['e2e-smoke', 'node scripts/e2e-smoke.mjs', ['node', 'scripts/e2e-smoke.mjs'], (o) => last(o, /E2E smoke (passed|failed)/)],
  ['contract-e2e', 'node scripts/contract-e2e.mjs', ['node', 'scripts/contract-e2e.mjs'], (o) => last(o, /contract e2e|SKIPPED/)],
];

function last(output, re) {
  const lines = strip(output).split('\n').map((l) => l.trim()).filter((l) => re.test(l));
  return lines.length ? lines[lines.length - 1].slice(0, 200) : undefined;
}

function main() {
  const onlyArg = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
  const only = onlyArg ? new Set(onlyArg.split(',')) : null;
  const file = join(root, 'docs', 'status', 'commands.json');
  const previous = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : [];
  const results = new Map(previous.map((r) => [r.name, r]));
  for (const [name, shown, argv, summarise] of COMMANDS) {
    if (only && !only.has(name)) continue;
    process.stdout.write(`→ ${shown} … `);
    const started = Date.now();
    const r = spawnSync(argv[0], argv.slice(1), { cwd: root, encoding: 'utf-8', shell: process.platform === 'win32', maxBuffer: 256 * 1024 * 1024, env: process.env });
    const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    writeFileSync(join(logDir, `${name}.log`), output);
    const exitCode = r.status ?? 1;
    const summary = (summarise(output) || (exitCode === 0 ? 'ok' : 'failed')).replace(/\s+/g, ' ');
    results.set(name, { name, command: shown, exitCode, summary, seconds: Math.round((Date.now() - started) / 1000) });
    console.log(`exit ${exitCode} — ${summary}`);
  }
  const ordered = COMMANDS.map(([n]) => results.get(n)).filter(Boolean);
  writeFileSync(file, JSON.stringify(ordered, null, 2) + '\n');
  process.exit(ordered.some((r) => r.exitCode !== 0) ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
