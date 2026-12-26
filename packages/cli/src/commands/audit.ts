/**
 * `pledge audit` (ROADMAP goal 49) — lists every security escape hatch in the
 * app and fails when one lacks a `// SAFETY: <reason>` justification.
 *
 * Escape hatches: `dangerouslySetInnerHTML`, `unsafeHtml(`/`unsafeSql(`/
 * `acrossTenants(`/`unsafeUrl(`/`unsafePath(`/`unsafeUnwrap(`, raw SQL string queries,
 * DOM HTML sinks (`innerHTML =`, `insertAdjacentHTML`, `document.write`),
 * relaxed CSP sources (`'unsafe-inline'`/`'unsafe-eval'`), granted
 * capabilities (`export const capabilities`), routes without the CSRF check
 * (`export const csrf = false`) and security opt-outs in
 * `pledge.config.*` (`listSecurityOptOuts`).
 *
 * A finding is justified by a `// SAFETY: <reason>` (or `/* SAFETY: ... *\/`)
 * comment on the same line or the line directly above. The ESLint rule
 * `pledge/require-safety-comment` (pledgestack-eslint-plugin) reports the same
 * source findings in the editor; keep ESCAPE_HATCH_PATTERNS in sync with its
 * copy (audit.test.ts asserts they match).
 */

import { readFileSync, readdirSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { AuditChainResult, PledgeConfig } from 'pledgestack-shared';

export type EscapeHatchKind =
  | 'dangerously-set-inner-html'
  | 'unsafe-html'
  | 'unsafe-sql'
  | 'across-tenants'
  | 'raw-sql'
  | 'unsafe-typed-value'
  | 'dom-html-sink'
  | 'relaxed-csp'
  | 'capabilities'
  | 'csrf-off'
  | 'config-opt-out';

export interface EscapeHatchPattern {
  kind: Exclude<EscapeHatchKind, 'config-opt-out'>;
  re: RegExp;
  description: string;
}

/** Source-level escape hatches. Mirrored in pledgestack-eslint-plugin. */
export const ESCAPE_HATCH_PATTERNS: readonly EscapeHatchPattern[] = [
  { kind: 'dangerously-set-inner-html', re: /\bdangerouslySetInnerHTML\b/, description: 'dangerouslySetInnerHTML' },
  { kind: 'unsafe-html', re: /\bunsafeHtml\s*\(/, description: 'unsafeHtml() trusts raw markup' },
  { kind: 'unsafe-sql', re: /\bunsafeSql\s*\(/, description: 'unsafeSql() trusts raw SQL text' },
  { kind: 'across-tenants', re: /\bacrossTenants\s*\(/, description: 'acrossTenants() reads or writes the rows of every tenant' },
  {
    kind: 'raw-sql',
    re: /\$(?:queryRawUnsafe|executeRawUnsafe)\s*\(|\bsql\.raw\s*\(|\.(?:query|execute|exec|prepare|unsafe)\s*\(\s*['"`]\s*(?:select|insert|update|delete|with|create|drop|alter|truncate|replace|merge|pragma)\b/i,
    description: 'raw SQL string query (use sql`...`)',
  },
  { kind: 'unsafe-typed-value', re: /\bunsafe(?:Url|Path|Unwrap)\s*\(/, description: 'unsafeUrl()/unsafePath()/unsafeUnwrap() bypasses a typed sink' },
  {
    kind: 'dom-html-sink',
    re: /\.(?:innerHTML|outerHTML)\s*\+?=(?!=)|\binsertAdjacentHTML\s*\(|\bdocument\.write(?:ln)?\s*\(/,
    description: 'DOM HTML sink (innerHTML/outerHTML/insertAdjacentHTML/document.write)',
  },
  { kind: 'relaxed-csp', re: /['"`]unsafe-(?:inline|eval|hashes)['"`]/, description: "relaxed CSP source ('unsafe-inline'/'unsafe-eval')" },
  { kind: 'capabilities', re: /\bexport\s+const\s+capabilities\b/, description: 'granted capabilities' },
  { kind: 'csrf-off', re: /\bexport\s+(?:(?:const|let|var)\s+csrf\s*(?::[^=]+)?=\s*false\b|\{[^}]*\bcsrf\b)/, description: 'csrf = false: the route accepts writes from other sites' },
];

const SAFETY = /(?:\/\/|\/\*)\s*SAFETY:\s*([^*\n]*[^*\s])/;

function isCommentOnly(line: string): boolean {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('{/*');
}

/** The `SAFETY:` reason on line `idx` or the line above it, or null. */
export function safetyJustification(lines: readonly string[], idx: number): string | null {
  for (const i of [idx, idx - 1]) {
    if (i < 0) continue;
    const m = SAFETY.exec(lines[i] ?? '');
    if (m) return m[1].trim();
  }
  return null;
}

/** "granted capabilities: db, net:api.example.com" — same literal-array rule as readDeclaredCapabilities. */
function describeCapabilities(source: string, fallback: string): string {
  const m = /export\s+const\s+capabilities\s*(?::[^=]+)?=\s*\[([^\]]*)\]/.exec(source);
  if (!m) return `${fallback} (not a literal array)`;
  const caps = [...m[1].matchAll(/['"`]([^'"`]+)['"`]/g)].map((x) => x[1]);
  return `${fallback}: ${caps.join(', ') || '(none)'}`;
}

export interface EscapeHatchHit {
  kind: EscapeHatchKind;
  description: string;
  line: number;
  column: number;
  snippet: string;
  justification: string | null;
}

/** Pure scanner: every escape hatch in `source`, with its justification. */
export function findEscapeHatches(source: string): EscapeHatchHit[] {
  const lines = source.split(/\r?\n/);
  const hits: EscapeHatchHit[] = [];
  lines.forEach((text, idx) => {
    if (isCommentOnly(text)) return;
    for (const p of ESCAPE_HATCH_PATTERNS) {
      const m = p.re.exec(text);
      if (!m) continue;
      hits.push({
        kind: p.kind,
        description: p.kind === 'capabilities' ? describeCapabilities(source, p.description) : p.description,
        line: idx + 1,
        column: m.index + 1,
        snippet: text.trim().slice(0, 160),
        justification: safetyJustification(lines, idx),
      });
    }
  });
  return hits;
}

export interface AuditFinding extends EscapeHatchHit {
  file: string;
  justified: boolean;
}

/** Config keys behind each `listSecurityOptOuts` message, for locating the SAFETY comment. */
const OPT_OUT_KEYS: ReadonlyArray<[RegExp, string]> = [
  [/^unsafe\.trustedTypes/, 'trustedTypes'],
  [/^unsafe\.egress/, 'egress'],
  [/^unsafe\.nodePermission/, 'nodePermission'],
  [/^unsafe\.inlineScripts/, 'inlineScripts'],
  [/^CSRF/, 'csrf'],
  [/^default security headers/, 'securityHeaders'],
  [/^CSP is report-only/, 'cspReportOnly'],
  [/^brute-force/, 'bruteForceProtection'],
  [/^rate limiting/, 'rateLimit'],
  [/^the supply-chain audit/, 'supplyChain'],
];

/** Findings for the security opt-outs `listOptOuts(config)` reports, justified from the config source. */
export function auditConfigOptOuts(
  optOuts: readonly string[],
  configSource: string | null,
  configFile = 'pledge.config.ts',
): AuditFinding[] {
  const lines = configSource ? configSource.split(/\r?\n/) : [];
  return optOuts.map((message) => {
    const key = OPT_OUT_KEYS.find(([re]) => re.test(message))?.[1];
    const idx = key ? lines.findIndex((l) => new RegExp(`\\b${key}\\s*:`).test(l) && !isCommentOnly(l)) : -1;
    const justification = idx >= 0 ? safetyJustification(lines, idx) : null;
    return {
      kind: 'config-opt-out' as const,
      description: `security opt-out: ${message}`,
      file: configFile,
      line: idx + 1,
      column: idx >= 0 ? 1 : 0,
      snippet: idx >= 0 ? lines[idx].trim() : message,
      justification,
      justified: justification !== null,
    };
  });
}

const SCAN_DIRS = ['app', 'lib', 'src', 'components'];
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const SKIP_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.ts$/;
const SKIP_DIR = new Set(['node_modules', 'dist', '.pledge', '.pledge-cache', '.git', '__tests__']);

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIR.has(entry.name)) yield* walk(p);
    } else if (SOURCE_FILE.test(entry.name) && !SKIP_FILE.test(entry.name)) {
      yield p;
    }
  }
}

export interface AuditReport {
  rootDir: string;
  findings: AuditFinding[];
  unjustified: number;
}

export interface RunAuditOptions {
  /** Security opt-out messages (from `listSecurityOptOuts(config)`). */
  optOuts?: readonly string[];
  /** Config file path relative to the root, if any. */
  configFile?: string | null;
}

/** Scans app/, lib/, src/, components/ under `rootDir`, plus the config opt-outs. */
export function runAudit(rootDir: string, options: RunAuditOptions = {}): AuditReport {
  const findings: AuditFinding[] = [];
  for (const d of SCAN_DIRS) {
    const base = join(rootDir, d);
    if (!existsSync(base)) continue;
    for (const file of walk(base)) {
      const rel = relative(rootDir, file).split(sep).join('/');
      for (const hit of findEscapeHatches(readFileSync(file, 'utf8'))) {
        findings.push({ ...hit, file: rel, justified: hit.justification !== null });
      }
    }
  }
  if (options.optOuts?.length) {
    const cfg = options.configFile ?? null;
    const source = cfg && existsSync(join(rootDir, cfg)) ? readFileSync(join(rootDir, cfg), 'utf8') : null;
    findings.push(...auditConfigOptOuts(options.optOuts, source, cfg ?? 'pledge.config'));
  }
  return { rootDir, findings, unjustified: findings.filter((f) => !f.justified).length };
}

/** Human-readable report. */
export function formatAudit(report: AuditReport): string {
  const out: string[] = ['', '  \x1b[1mpledge audit\x1b[0m — security escape hatches', ''];
  if (report.findings.length === 0) {
    out.push('  \x1b[32m✓\x1b[0m No escape hatches found.', '');
    return out.join('\n');
  }
  for (const f of report.findings) {
    const where = f.line > 0 ? `${f.file}:${f.line}` : f.file;
    const mark = f.justified ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m';
    out.push(`  ${mark} ${where}  ${f.description}`);
    out.push(`      ${f.justified ? `SAFETY: ${f.justification}` : 'unjustified — add a `// SAFETY: <reason>` comment on this or the previous line'}`);
  }
  out.push('', `  ${report.findings.length} escape hatch(es), ${report.unjustified} unjustified.`, '');
  return out.join('\n');
}

export const CONFIG_FILES = ['pledgestack.config.ts', 'pledgestack.config.js', 'pledge.config.ts', 'pledge.config.js', 'pledge.config.mjs'];

export interface AuditCommandOptions {
  dir?: string;
  json?: boolean;
  /** `--diff <git-ref>`: report only what changed against that ref (ROADMAP-2 goal 151). */
  diff?: string;
  /** `--markdown`: the diff as a pull-request comment. */
  markdown?: boolean;
  /** `--output <file>`: also write the report (markdown or JSON) to a file. */
  output?: string;
}

/** Runs the audit of `rootDir`, config opt-outs included. */
async function auditDir(rootDir: string): Promise<AuditReport> {
  const configFile = CONFIG_FILES.find((f) => existsSync(join(rootDir, f))) ?? null;
  let optOuts: string[] = [];
  if (configFile) {
    const { loadConfig } = await import('../config-loader');
    const { listSecurityOptOuts } = await import('pledgestack-shared');
    const config: PledgeConfig = await loadConfig(rootDir);
    optOuts = listSecurityOptOuts(config);
  }
  return runAudit(rootDir, { optOuts, configFile });
}

/** `pledge audit [dir] [--json] [--diff <ref> [--markdown] [--output <file>]]`. */
export async function auditCommand(opts: AuditCommandOptions = {}): Promise<AuditReport | AuditDiff> {
  const rootDir = resolve(opts.dir ?? process.cwd());
  if (opts.diff) return auditDiffCommand(rootDir, opts.diff, opts);
  const report = await auditDir(rootDir);
  if (opts.json) console.log(JSON.stringify(report, null, 2));
  else console.log(formatAudit(report));
  if (opts.output) writeFileSync(opts.output, JSON.stringify(report, null, 2) + '\n');
  if (report.unjustified > 0) process.exitCode = 1;
  return report;
}

// ── `pledge audit --diff <ref>` (ROADMAP-2 goal 151) ─────────────────────

export interface AuditDiff {
  base: string;
  /** Findings in the working tree that the base ref does not have. */
  added: AuditFinding[];
  /** Findings the base ref had that are gone. */
  removed: AuditFinding[];
  /** Added findings without a `// SAFETY:` justification. */
  unjustifiedAdded: number;
}

/**
 * Identity of a finding across two trees: its file, kind and what it says —
 * not its line, so moving code is not a change, while a capability list
 * that grows (its description lists the capabilities) is.
 */
function findingKey(f: AuditFinding): string {
  return `${f.file}\u0000${f.kind}\u0000${f.description}\u0000${f.snippet}`;
}

/** Pure diff of two audit reports (multiset by `findingKey`). */
export function diffAudits(base: AuditReport, head: AuditReport, baseRef = 'base'): AuditDiff {
  const count = (list: AuditFinding[]) => {
    const m = new Map<string, number>();
    for (const f of list) m.set(findingKey(f), (m.get(findingKey(f)) ?? 0) + 1);
    return m;
  };
  const extra = (from: AuditFinding[], other: Map<string, number>) => {
    const seen = new Map<string, number>();
    return from.filter((f) => {
      const k = findingKey(f);
      const n = (seen.get(k) ?? 0) + 1;
      seen.set(k, n);
      return n > (other.get(k) ?? 0);
    });
  };
  const added = extra(head.findings, count(base.findings));
  const removed = extra(base.findings, count(head.findings));
  return { base: baseRef, added, removed, unjustifiedAdded: added.filter((f) => !f.justified).length };
}

const KIND_TITLE: Record<EscapeHatchKind, string> = {
  'dangerously-set-inner-html': 'Unsafe sink',
  'unsafe-html': 'Unsafe sink',
  'unsafe-sql': 'Unsafe sink',
  'raw-sql': 'Unsafe sink',
  'across-tenants': 'Queries that see every tenant',
  'unsafe-typed-value': 'Unsafe sink',
  'dom-html-sink': 'Unsafe sink',
  'relaxed-csp': 'Relaxed CSP',
  capabilities: 'Capability',
  'csrf-off': 'Security opt-out',
  'config-opt-out': 'Security opt-out',
};

const mdCell = (s: string) => s.replace(/\|/g, '\\|').replace(/`/g, "'").replace(/\r?\n/g, ' ');

/** The diff as a pull-request comment (markdown). Empty diff: a one-line all-clear. */
export function formatAuditDiffMarkdown(diff: AuditDiff, title = 'pledge audit --diff'): string {
  const out = [`<!-- pledge-audit-diff -->`, `### ${title} (against \`${diff.base}\`)`, ''];
  if (diff.added.length === 0 && diff.removed.length === 0) {
    out.push('No new unsafe sinks, capabilities, relaxed CSP or security opt-outs.', '');
    return out.join('\n');
  }
  if (diff.added.length) {
    out.push(`**${diff.added.length} new** (${diff.unjustifiedAdded} without a \`// SAFETY:\` reason):`, '', '| | Kind | Where | What | Justification |', '|---|---|---|---|---|');
    for (const f of diff.added) {
      const where = f.line > 0 ? `${f.file}:${f.line}` : f.file;
      out.push(`| ${f.justified ? '✓' : '✗'} | ${KIND_TITLE[f.kind]} | \`${mdCell(where)}\` | ${mdCell(f.description)} | ${f.justified ? mdCell(f.justification ?? '') : '**missing**'} |`);
    }
    out.push('');
  }
  if (diff.removed.length) {
    out.push(`${diff.removed.length} removed: ${diff.removed.map((f) => `${KIND_TITLE[f.kind]} in \`${mdCell(f.file)}\``).join(', ')}.`, '');
  }
  return out.join('\n');
}

/** Human-readable diff for the terminal. */
export function formatAuditDiff(diff: AuditDiff): string {
  const out = ['', `  \x1b[1mpledge audit --diff ${diff.base}\x1b[0m`, ''];
  if (!diff.added.length && !diff.removed.length) {
    out.push('  \x1b[32m✓\x1b[0m No new escape hatches.', '');
    return out.join('\n');
  }
  for (const f of diff.added) {
    const where = f.line > 0 ? `${f.file}:${f.line}` : f.file;
    out.push(`  + ${f.justified ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m'} ${where}  ${f.description}`);
  }
  for (const f of diff.removed) out.push(`  - ${f.file}  ${f.description}`);
  out.push('', `  ${diff.added.length} added (${diff.unjustifiedAdded} unjustified), ${diff.removed.length} removed.`, '');
  return out.join('\n');
}

function git(cwd: string, args: string[]): { ok: boolean; out: string; err: string } {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout ?? '', err: (r.stderr ?? '') + (r.error ? String(r.error) : '') };
}

/**
 * Writes the files `runAudit` reads (app/, lib/, src/, components/ and the
 * config), plus `extraPaths` (files or folders; `pledge report --diff` adds
 * package.json, the capability lock and middleware), as they are at `ref`
 * into `dest`. Paths are relative to `rootDir`, which may be a subdirectory
 * of the repository.
 */
export function snapshotRef(rootDir: string, ref: string, dest: string, extraPaths: readonly string[] = []): void {
  if (!/^[\w./@^~{}-]+$/.test(ref) || ref.startsWith('-')) throw new Error(`--diff: not a git ref: ${ref}`);
  const verify = git(rootDir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (!verify.ok) throw new Error(`--diff: unknown git ref "${ref}" (fetch it first, e.g. git fetch origin ${ref})`);
  const list = git(rootDir, ['ls-tree', '-r', '--name-only', ref, '--', ...new Set([...SCAN_DIRS, ...CONFIG_FILES, ...extraPaths])]);
  if (!list.ok) throw new Error(`--diff: git ls-tree failed: ${list.err.trim()}`);
  for (const rel of list.out.split('\n').map((l) => l.trim()).filter(Boolean)) {
    if (rel.startsWith('..') || rel.includes('\\')) continue;
    const show = spawnSync('git', ['show', `${ref}:./${rel}`], { cwd: rootDir, maxBuffer: 64 * 1024 * 1024 });
    if (show.status !== 0) continue;
    const target = join(dest, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, show.stdout);
  }
}

async function auditDiffCommand(rootDir: string, ref: string, opts: AuditCommandOptions): Promise<AuditDiff> {
  // Inside the app, so the base config resolves the app's node_modules; a
  // fresh name each run, so a cached config module is never reused.
  const snapshot = join(rootDir, '.pledge', `audit-base-${process.pid}-${Date.now().toString(36)}`);
  rmSync(snapshot, { recursive: true, force: true });
  mkdirSync(snapshot, { recursive: true });
  try {
    snapshotRef(rootDir, ref, snapshot);
    const [base, head] = [await auditDir(snapshot), await auditDir(rootDir)];
    const diff = diffAudits(base, head, ref);
    const text = opts.markdown ? formatAuditDiffMarkdown(diff) : opts.json ? JSON.stringify(diff, null, 2) : formatAuditDiff(diff);
    console.log(text);
    if (opts.output) writeFileSync(opts.output, opts.markdown ? text + '\n' : JSON.stringify(diff, null, 2) + '\n');
    if (diff.unjustifiedAdded > 0) process.exitCode = 1;
    return diff;
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

/**
 * `pledge audit verify-log <file>` (ROADMAP-2 goal 143) — checks the hash
 * chain of a JSON-lines audit log written by `pledgestack/kit`'s
 * `jsonlAuditSink`. Exit code 1 when any entry was edited, removed,
 * inserted or reordered.
 */
export async function verifyLogCommand(file: string | undefined, opts: { from?: string; json?: boolean } = {}): Promise<AuditChainResult> {
  if (!file) throw new Error('usage: pledge audit verify-log <file.jsonl>');
  const { parseAuditLogLines, verifyAuditChain, GENESIS_HASH } = await import('pledgestack-shared');
  const { entries, badLine } = parseAuditLogLines(readFileSync(file, 'utf-8'));
  const result: AuditChainResult = badLine
    ? { ok: false, count: entries.length, brokenAt: entries.length, reason: `line ${badLine} is not a JSON entry` }
    : verifyAuditChain(entries, opts.from ?? GENESIS_HASH);
  if (opts.json) console.log(JSON.stringify(result));
  else if (result.ok) console.log(`  ✓ audit log intact: ${result.count} entries, chain verified`);
  else console.error(`  ✖ audit log tampered at entry ${result.brokenAt}: ${result.reason}`);
  if (!result.ok) process.exitCode = 1;
  return result;
}
