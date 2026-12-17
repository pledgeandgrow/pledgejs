/**
 * `pledge qualify` (ROADMAP goal 50) — machine-readable evidence that each
 * security rule holds.
 *
 * Rules come from the exploit-class table in `docs/security.md` (goal 33):
 * one row per exploit class with the tests that must fail if the protection
 * regresses. Output:
 *
 *   { framework, version, generatedAt,
 *     rules: [{ id, title, test, tests, coverage, status: 'pass' | 'fail' | 'missing' }] }
 *
 * In the framework repo (or with `--run`) the listed vitest files are run
 * with `vitest run <files> --reporter=json`; elsewhere only file existence
 * is reported (`pass` = present, `missing` = absent). Compile-fail tests
 * (`*.typetest.ts`) are enforced by `pnpm typecheck`, so they count by
 * existence in both modes.
 *
 * Parsing and evaluation are pure (`parseExploitTable`, `evaluateRules`);
 * `qualifyCommand` is the thin I/O shell.
 */

import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { piiFlowReport, piiFlowTargets, type PiiFlowReport } from './pii-flow';

export type Coverage = 'covered' | 'partial' | 'open';
export type RuleStatus = 'pass' | 'fail' | 'missing';

export interface ExploitRow {
  id: string;
  title: string;
  mechanism: string;
  tests: string[];
  coverage: Coverage;
}

export interface QualifyRule {
  id: string;
  title: string;
  /** Primary test file (first listed), or '' when the row names none. */
  test: string;
  tests: string[];
  coverage: Coverage;
  status: RuleStatus;
}

export interface QualifyEvidence {
  framework: 'pledgestack';
  version: string;
  generatedAt: string;
  mode: 'run' | 'existence';
  rules: QualifyRule[];
  /**
   * ROADMAP-2 goal 164: where each `.pii()` field can flow (logs, analytics,
   * exports, audit, email, network), per app — the project's `app/`, or in
   * the framework repo every starter that declares PII (the kit fixtures).
   */
  piiFlows: PiiFlowReport[];
}

const COVERAGE = new Set<Coverage>(['covered', 'partial', 'open']);

function cells(row: string): string[] {
  return row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

/**
 * Parses the exploit-class table: the first markdown table whose header has
 * `ID`, `Exploit class`, `Mechanism`, `Test…` and `Status` columns. Tests are
 * the backtick-quoted paths in the test cell; status is its first word.
 * Same grammar as scripts/check-exploit-table.mjs.
 */
export function parseExploitTable(markdown: string): ExploitRow[] {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\|\s*ID\s*\|\s*Exploit class\s*\|/i.test(l));
  if (start === -1) throw new Error('docs/security.md: exploit-class table not found (header "| ID | Exploit class | ...")');
  const header = cells(lines[start]).map((h) => h.toLowerCase());
  const col = (name: string) => header.findIndex((h) => h.startsWith(name));
  const [iId, iClass, iMech, iTest, iStatus] = [col('id'), col('exploit class'), col('mechanism'), col('test'), col('status')];
  if ([iId, iClass, iMech, iTest, iStatus].some((i) => i < 0)) throw new Error('docs/security.md: exploit-class table is missing a column');
  const rows: ExploitRow[] = [];
  for (let i = start + 2; i < lines.length && lines[i].trim().startsWith('|'); i++) {
    const c = cells(lines[i]);
    const coverage = (c[iStatus] ?? '').toLowerCase().match(/^[a-z]+/)?.[0] as Coverage | undefined;
    if (!coverage || !COVERAGE.has(coverage)) throw new Error(`docs/security.md: row ${c[iId]} has invalid status "${c[iStatus]}"`);
    rows.push({
      id: c[iId].replace(/`/g, ''),
      title: c[iClass],
      mechanism: c[iMech],
      tests: [...(c[iTest] ?? '').matchAll(/`([^`]+\.(?:test|typetest)\.tsx?)`/g)].map((m) => m[1]),
      coverage,
    });
  }
  return rows;
}

export interface TestOutcomes {
  /** Repo-relative path → passed? (absent = not run). */
  results: ReadonlyMap<string, boolean>;
  exists(path: string): boolean;
}

/** Pure: combines table rows with file existence and (optional) vitest results. */
export function evaluateRules(rows: readonly ExploitRow[], outcomes: TestOutcomes): QualifyRule[] {
  return rows.map((row) => {
    let status: RuleStatus = 'pass';
    if (row.tests.length === 0 || row.tests.some((t) => !outcomes.exists(t))) status = 'missing';
    else if (row.tests.some((t) => outcomes.results.get(t) === false)) status = 'fail';
    return { id: row.id, title: row.title, test: row.tests[0] ?? '', tests: row.tests, coverage: row.coverage, status };
  });
}

/** Parses vitest's JSON reporter output into repo-relative path → passed. */
export function parseVitestJson(json: string, rootDir: string): Map<string, boolean> {
  const data = JSON.parse(json) as { testResults?: Array<{ name: string; status: string }> };
  const root = rootDir.replace(/\\/g, '/').replace(/\/$/, '') + '/';
  const out = new Map<string, boolean>();
  for (const r of data.testResults ?? []) {
    const name = r.name.replace(/\\/g, '/');
    const rel = name.toLowerCase().startsWith(root.toLowerCase()) ? name.slice(root.length) : name;
    out.set(rel, r.status === 'passed');
  }
  return out;
}

export function isFrameworkRepo(rootDir: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as { name?: string };
    return pkg.name === 'pledgestack-monorepo' && existsSync(join(rootDir, 'packages', 'server'));
  } catch {
    return false;
  }
}

export function frameworkVersion(rootDir: string): string {
  for (const candidate of [join(rootDir, 'packages', 'cli', 'package.json')]) {
    try {
      return (JSON.parse(readFileSync(candidate, 'utf8')) as { version: string }).version;
    } catch {
      /* next */
    }
  }
  // The CLI's own package.json: dist/ in the published build, src/commands/ when run from source.
  for (const rel of ['../package.json', '../../package.json']) {
    try {
      const pkg = JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8')) as { name?: string; version: string };
      if (pkg.name === 'pledgestack') return pkg.version;
    } catch {
      /* next */
    }
  }
  return 'unknown';
}

function runVitest(rootDir: string, files: string[]): Map<string, boolean> {
  const dir = mkdtempSync(join(tmpdir(), 'pledge-qualify-'));
  const outFile = join(dir, 'vitest.json');
  try {
    // Run vitest's own entry with this Node binary: argv only, no shell
    // (SECURITY-100 #62), and no reliance on npx .cmd shims on Windows.
    const entry = join(rootDir, 'node_modules', 'vitest', 'vitest.mjs');
    if (!existsSync(entry)) throw new Error(`vitest not installed in ${rootDir} — run pnpm install, or use pledge qualify without --run`);
    const args = [entry, 'run', ...files, '--reporter=json', `--outputFile=${outFile}`, '--maxWorkers=2'];
    const r = spawnSync(process.execPath, args, { cwd: rootDir, stdio: 'ignore' });
    if (!existsSync(outFile)) {
      throw new Error(`vitest did not produce a JSON report (exit ${r.status ?? 'signal'})`);
    }
    return parseVitestJson(readFileSync(outFile, 'utf8'), rootDir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface QualifyOptions {
  dir?: string;
  /**
   * `true` runs the tests even outside the framework repo; `false` only
   * checks existence; unset = run when inside the framework repo.
   */
  run?: boolean;
  /** Pretty-print (default) or compact JSON. */
  compact?: boolean;
}

/** Builds the evidence document (does not print). */
export function qualify(opts: QualifyOptions = {}): QualifyEvidence {
  const rootDir = opts.dir ?? process.cwd();
  const doc = join(rootDir, 'docs', 'security.md');
  if (!existsSync(doc)) throw new Error(`${doc} not found — run pledge qualify from the framework repo root (or pass its path)`);
  const rows = parseExploitTable(readFileSync(doc, 'utf8'));
  const exists = (p: string) => existsSync(join(rootDir, p));
  const mode: QualifyEvidence['mode'] = (opts.run ?? isFrameworkRepo(rootDir)) ? 'run' : 'existence';
  let results = new Map<string, boolean>();
  if (mode === 'run') {
    const files = [...new Set(rows.flatMap((r) => r.tests))].filter((t) => /\.test\.tsx?$/.test(t) && exists(t));
    if (files.length) results = runVitest(rootDir, files);
    // A listed test file vitest did not report on did not run — that is a failure, not a pass.
    for (const f of files) if (!results.has(f)) results.set(f, false);
  }
  return {
    framework: 'pledgestack',
    version: frameworkVersion(rootDir),
    generatedAt: new Date().toISOString(),
    mode,
    rules: evaluateRules(rows, { results, exists }),
    piiFlows: piiFlowTargets(rootDir, isFrameworkRepo(rootDir))
      .map((t) => piiFlowReport(t.dir, t.label))
      .filter((r) => r.fields.length > 0),
  };
}

/** `pledge qualify [--run]` — prints JSON evidence; exit 1 when a rule fails or a covered rule is missing its test. */
export async function qualifyCommand(opts: QualifyOptions = {}): Promise<QualifyEvidence> {
  const evidence = qualify(opts);
  console.log(JSON.stringify(evidence, null, opts.compact ? 0 : 2));
  if (evidence.rules.some((r) => r.status === 'fail' || (r.status === 'missing' && r.coverage === 'covered'))) {
    process.exitCode = 1;
  }
  return evidence;
}
