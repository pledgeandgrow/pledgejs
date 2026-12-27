/**
 * `pledge report`: the compliance report (docs/design/compliance-report.md).
 *
 * One document, `pledge-report/v1`, assembled from what the framework already
 * knows about the app. Each section reuses an existing command, which keeps
 * working on its own:
 *
 *   access        who can do what            access-inventory.ts (`pledge report access`)
 *   personalData  PII fields, settings       privacy-manifest.ts (`pledge privacy`)
 *   dataFlows     where PII can go           pii-flow.ts (via the privacy manifest)
 *   network       outbound hosts, egress     privacy-manifest.ts
 *   dependencies  capabilities vs the lock   capability-diff.ts (`pledge audit capabilities`)
 *   rules         exploit-class evidence     qualify.ts (`pledge qualify`), framework repo only
 *   exceptions    escape hatches, opt-outs   audit.ts (`pledge audit`)
 *   runtime       protections in force       pledge.config
 *   build         the last build             `.pledge/` (byte-for-byte proof: `pledge verify`)
 *
 * Every section has a status (pass / warn / fail / skipped), a one-line
 * summary, its findings and its data. A finding is an error (exit 1), a
 * warning (exit 1 with --strict) or info.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { listSecurityOptOuts, type PledgeConfig } from 'pledgestack-shared';
import type { AccessInventory } from './access-inventory';
import { CONFIG_FILES, runAudit, type AuditReport } from './audit';
import { CAPABILITY_LOCK_FILE, MANIFEST_FILE, capabilityLockFromReport, diffCapabilityLocks, parseCapabilityLock, type CapabilityChange } from './capability-diff';
import { buildPrivacyManifest, type PrivacyManifest } from './privacy-manifest';
import { frameworkVersion, isFrameworkRepo, qualify, type QualifyRule } from './qualify';

export const REPORT_SCHEMA = 'pledge-report/v1';

export type SectionId = 'access' | 'personalData' | 'dataFlows' | 'network' | 'dependencies' | 'rules' | 'exceptions' | 'runtime' | 'build';
export type SectionStatus = 'pass' | 'warn' | 'fail' | 'skipped';
export type ReportLevel = 'error' | 'warning' | 'info';

export interface ReportFinding {
  section: SectionId;
  level: ReportLevel;
  code: string;
  message: string;
  file?: string;
  line?: number;
}

export interface ReportSection<D = unknown> {
  title: string;
  status: SectionStatus;
  /** One line for the terminal: `41 actions, 38 routes`. */
  summary: string;
  /** What passing means, or why the section was skipped. */
  verdict: string;
  findings: ReportFinding[];
  data: D;
}

export interface ComplianceReport {
  schema: typeof REPORT_SCHEMA;
  app: string;
  version: string | null;
  framework: { name: 'pledgestack'; version: string };
  generatedAt: string;
  /** The commit the report describes; `dirty` when the app has uncommitted changes. */
  commit: { sha: string; dirty: boolean } | null;
  sections: Record<SectionId, ReportSection>;
  counts: { errors: number; warnings: number; info: number };
}

export const SECTION_ORDER: SectionId[] = ['access', 'personalData', 'dataFlows', 'network', 'dependencies', 'rules', 'exceptions', 'runtime', 'build'];

export interface ComplianceInputs {
  config: PledgeConfig;
  /** The access inventory (built by the caller: it needs the route resolver). */
  access: AccessInventory;
  now?: Date;
  /** Injectable for tests; defaults to git in the app's root. */
  commit?: ComplianceReport['commit'];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function statusOf(findings: readonly ReportFinding[]): SectionStatus {
  if (findings.some((f) => f.level === 'error')) return 'fail';
  if (findings.some((f) => f.level === 'warning')) return 'warn';
  return 'pass';
}

function section<D>(title: string, summary: string, verdict: string, findings: ReportFinding[], data: D, status?: SectionStatus): ReportSection<D> {
  return { title, status: status ?? statusOf(findings), summary, verdict, findings, data };
}

export function gitCommit(rootDir: string): ComplianceReport['commit'] {
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const status = execFileSync('git', ['status', '--porcelain', '--', '.'], { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return { sha, dirty: status.trim().length > 0 };
  } catch {
    return null;
  }
}

function packageInfo(rootDir: string): { name: string | null; version: string | null } {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as { name?: string; version?: string };
    return { name: pkg.name ?? null, version: pkg.version ?? null };
  } catch {
    return { name: null, version: null };
  }
}

// ── Sections ────────────────────────────────────────────────────────────

function accessSection(inv: AccessInventory): ReportSection<AccessInventory> {
  const findings = inv.findings.map((f): ReportFinding => ({ section: 'access', ...f }));
  const count = (k: string) => inv.entries.filter((e) => e.kind === k).length;
  const writes = inv.entries.filter((e) => e.write);
  const unguarded = writes.filter((e) => !e.authenticated && !e.signature && !e.publicReason).length;
  const parts = [plural(count('action'), 'action'), plural(count('route'), 'route method'), plural(count('page'), 'page')];
  if (count('query')) parts.splice(1, 0, plural(count('query'), 'query', 'queries'));
  if (count('server-function')) parts.splice(1, 0, plural(count('server-function'), 'server function'));
  return section('Access control', parts.join(', '), unguarded ? `${plural(unguarded, 'write')} without a guard` : 'every write has a guard', findings, inv);
}

const NETWORK_CODES = new Set(['unrestricted-network', 'egress-not-enforced']);

function privacyFindings(m: PrivacyManifest, network: boolean, id: SectionId): ReportFinding[] {
  return m.findings
    .filter((f) => NETWORK_CODES.has(f.code) === network)
    .map((f) => ({ section: id, level: f.level, code: `PRIVACY_${f.code.toUpperCase().replace(/-/g, '_')}`, message: f.message }));
}

function personalDataSection(m: PrivacyManifest): ReportSection {
  const findings = privacyFindings(m, false, 'personalData');
  const tables = new Set(m.personalData.map((f) => f.table)).size;
  const noRetention = m.personalData.filter((f) => f.retain === null).length;
  return section(
    'Personal data',
    `${plural(m.personalData.length, 'personal field')} in ${plural(tables, 'table')}`,
    noRetention ? `${plural(noRetention, 'field')} without a retention period` : m.personalData.length ? 'every field has a retention period' : 'no personal data declared',
    findings,
    { schemas: m.schemas, fields: m.personalData, settings: m.settings },
  );
}

/** `appPrefix`: flow files are relative to the app folder; the report's are relative to the project root. */
function dataFlowsSection(m: PrivacyManifest, appPrefix: string): ReportSection {
  const sinks = [...new Set(m.flows.map((f) => f.sink))].sort();
  const findings: ReportFinding[] = m.flows
    .filter((f) => f.protection.startsWith('not '))
    .map((f) => ({ section: 'dataFlows', level: 'warning', code: `FLOW_${f.sink.toUpperCase()}_UNPROTECTED`, message: `${f.field} can reach ${f.sink} through ${f.via}: ${f.protection}`, file: `${appPrefix}${f.file}`, line: f.line }));
  return section(
    'Data flows',
    m.flows.length ? `PII can reach ${sinks.join(', ')}` : 'no PII flow found',
    findings.length ? `${plural(findings.length, 'flow')} unprotected` : 'every flow protected or expected',
    findings,
    { flows: m.flows.map((f) => ({ ...f, file: `${appPrefix}${f.file}` })) },
  );
}

function networkSection(m: PrivacyManifest): ReportSection {
  const findings = privacyFindings(m, true, 'network');
  return section(
    'Network',
    `${plural(m.network.hosts.length, 'outbound host')}`,
    m.network.enforced && !m.network.unrestricted ? 'egress enforced: the list is complete' : 'egress not enforced: list may be incomplete',
    findings,
    m.network,
  );
}

function dependenciesSection(rootDir: string, outDir: string): ReportSection {
  const manifestPath = join(rootDir, outDir, MANIFEST_FILE);
  const lockPath = join(rootDir, CAPABILITY_LOCK_FILE);
  if (!existsSync(manifestPath)) {
    return section('Dependencies', 'not built', 'run `pledge build` to record capabilities', [], { lock: existsSync(lockPath) }, 'skipped');
  }
  let current;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { capabilities_report?: unknown };
    if (manifest.capabilities_report === undefined) throw new Error('no capabilities_report');
    current = capabilityLockFromReport(manifest.capabilities_report);
  } catch {
    return section('Dependencies', 'no capability record', `${MANIFEST_FILE} has no capabilities report (needs PledgePack manifest v2 or later)`, [], {}, 'skipped');
  }
  const entries = Object.keys(current.packages).length;
  if (!existsSync(lockPath)) {
    const f: ReportFinding = { section: 'dependencies', level: 'warning', code: 'DEPS_NO_LOCK', message: `no ${CAPABILITY_LOCK_FILE}: run \`pledge audit capabilities\` and commit it, so a dependency that gains a capability is noticed.` };
    return section('Dependencies', `${plural(entries, 'package or module', 'packages and modules')}`, 'no committed lock to compare against', [f], { packages: current.packages, gained: [] });
  }
  const diff = diffCapabilityLocks(parseCapabilityLock(readFileSync(lockPath, 'utf8')), current, CAPABILITY_LOCK_FILE);
  const findings = diff.gained.map((c: CapabilityChange): ReportFinding => ({
    section: 'dependencies',
    level: 'warning',
    code: c.isNew ? 'DEPS_NEW_WITH_CAPABILITIES' : 'DEPS_CAPABILITY_GAINED',
    message: `${c.kind} ${c.name} ${c.isNew ? 'is new and uses' : 'now uses'} ${c.added.join(', ')} (not in ${CAPABILITY_LOCK_FILE})`,
  }));
  return section(
    'Dependencies',
    `${plural(entries, 'package or module', 'packages and modules')}`,
    findings.length ? `${plural(findings.length, 'capability change')} since the lock` : 'matches the committed lock',
    findings,
    { packages: current.packages, gained: diff.gained, reduced: diff.reduced },
  );
}

function rulesSection(rootDir: string, version: string, run: boolean): ReportSection {
  if (!isFrameworkRepo(rootDir)) {
    return section(
      'Security rules',
      `pledgestack ${version}`,
      'qualified by the framework release',
      [],
      { framework: version },
      'skipped',
    );
  }
  const evidence = qualify({ dir: rootDir, run });
  const findings = evidence.rules
    .filter((r: QualifyRule) => r.status === 'fail' || (r.status === 'missing' && r.coverage === 'covered'))
    .map((r): ReportFinding => ({ section: 'rules', level: 'error', code: r.status === 'fail' ? 'RULE_FAILS' : 'RULE_TEST_MISSING', message: `${r.id} ${r.title}: ${r.status === 'fail' ? 'its tests fail' : `test ${r.test} is missing`}`, file: r.test || undefined }));
  const passed = evidence.rules.filter((r) => r.status === 'pass').length;
  return section('Security rules', `${plural(evidence.rules.length, 'rule')}`, `${passed} pass${evidence.mode === 'existence' ? ' (test files present; --run executes them)' : ''}`, findings, { mode: evidence.mode, rules: evidence.rules });
}

function exceptionsSection(audit: AuditReport): ReportSection {
  const findings = audit.findings.map((f): ReportFinding => ({
    section: 'exceptions',
    level: f.justified ? 'info' : 'error',
    code: f.justified ? 'EXCEPTION_JUSTIFIED' : 'EXCEPTION_UNJUSTIFIED',
    message: f.justified ? `${f.description}: ${f.justification}` : `${f.description} without a // SAFETY: <reason> comment`,
    file: f.file,
    line: f.line || undefined,
  }));
  return section(
    'Exceptions',
    `${plural(audit.findings.length, 'escape hatch', 'escape hatches')}`,
    audit.unjustified ? `${audit.unjustified} without a justification` : audit.findings.length ? 'all justified' : 'none',
    findings,
    { findings: audit.findings },
  );
}

function runtimeSection(config: PledgeConfig): ReportSection {
  const c = config as PledgeConfig & { siteUrl?: string; cspReportOnly?: boolean; bruteForceProtection?: boolean };
  const data = {
    security: c.security ?? 'standard',
    csp: c.cspReportOnly ? 'report-only' : 'enforced',
    csrf: c.csrf === false || c.unsafe?.csrf === false ? 'off' : 'on',
    rateLimit: c.rateLimit === false ? 'off' : 'on',
    bruteForceProtection: c.bruteForceProtection === false ? 'off' : 'on',
    egress: c.unsafe?.egress === false ? 'off' : 'on',
    nodePermission: c.unsafe?.nodePermission === false ? 'off' : 'on',
    siteUrl: c.siteUrl ?? null,
    optOuts: listSecurityOptOuts(config),
  };
  const findings: ReportFinding[] = [];
  if (!data.siteUrl) {
    findings.push({ section: 'runtime', level: 'info', code: 'RUNTIME_NO_SITE_URL', message: 'siteUrl is not set: absolute URLs use the bind address. Set it when the server listens on 0.0.0.0 or behind a proxy.' });
  }
  const off = Object.entries(data).filter(([, v]) => v === 'off' || v === 'report-only').map(([k]) => k);
  return section(
    'Runtime',
    `security profile ${data.security}, CSP ${data.csp}`,
    off.length ? `weakened: ${off.join(', ')} (see Exceptions)` : 'every default protection on',
    findings,
    data,
  );
}

function buildSection(rootDir: string, outDir: string): ReportSection {
  const manifestPath = join(rootDir, outDir, MANIFEST_FILE);
  if (!existsSync(manifestPath)) {
    return section('Build', 'not built', 'run `pledge build`, then `pledge verify`', [], { built: false }, 'skipped');
  }
  const builtAt = statSync(manifestPath).mtime.toISOString();
  return section('Build', `built ${builtAt.slice(0, 16).replace('T', ' ')} UTC`, 'not compared: run `pledge verify`', [], { built: true, builtAt, manifest: `${outDir}/${MANIFEST_FILE}` }, 'skipped');
}

// ── Assembly ────────────────────────────────────────────────────────────

export interface BuildReportOptions {
  /** Run the security-rule tests (framework repo only). */
  runRules?: boolean;
}

export function buildComplianceReport(inputs: ComplianceInputs, options: BuildReportOptions = {}): ComplianceReport {
  const { config, access } = inputs;
  const rootDir = config.rootDir;
  const outDir = typeof config.outDir === 'string' ? config.outDir : '.pledge';
  const pkg = packageInfo(rootDir);
  const fw = frameworkVersion(rootDir);
  const privacy = buildPrivacyManifest(config, { appDir: resolve(rootDir, config.appDir ?? 'app') });
  const configFile = CONFIG_FILES.find((f) => existsSync(join(rootDir, f))) ?? null;
  const audit = runAudit(rootDir, { optOuts: listSecurityOptOuts(config), configFile });

  const sections: Record<SectionId, ReportSection> = {
    access: accessSection(access),
    personalData: personalDataSection(privacy),
    dataFlows: dataFlowsSection(privacy, `${(config.appDir ?? 'app').replace(/\\/g, '/').replace(/\/+$/, '')}/`),
    network: networkSection(privacy),
    dependencies: dependenciesSection(rootDir, outDir),
    rules: rulesSection(rootDir, fw, options.runRules ?? false),
    exceptions: exceptionsSection(audit),
    runtime: runtimeSection(config),
    build: buildSection(rootDir, outDir),
  };
  const all = SECTION_ORDER.flatMap((id) => sections[id].findings);
  return {
    schema: REPORT_SCHEMA,
    app: pkg.name ?? access.app,
    version: pkg.version,
    framework: { name: 'pledgestack', version: fw },
    generatedAt: (inputs.now ?? new Date()).toISOString(),
    commit: inputs.commit !== undefined ? inputs.commit : gitCommit(rootDir),
    sections,
    counts: {
      errors: all.filter((f) => f.level === 'error').length,
      warnings: all.filter((f) => f.level === 'warning').length,
      info: all.filter((f) => f.level === 'info').length,
    },
  };
}

/** Exit code: 1 on any error, or on any warning with `strict`. */
export function reportExitCode(report: ComplianceReport, strict = false): number {
  return report.counts.errors || (strict && report.counts.warnings) ? 1 : 0;
}

const MARK: Record<SectionStatus, string> = { pass: '✓', warn: '⚠', fail: '✖', skipped: '–' };

/** The terminal summary: one line per section, then the errors and warnings. */
export function formatReportSummary(report: ComplianceReport, options: { color?: boolean } = {}): string[] {
  const paint = (status: SectionStatus, text: string) => {
    if (!options.color) return text;
    const code = status === 'pass' ? 32 : status === 'warn' ? 33 : status === 'fail' ? 31 : 90;
    return `\x1b[${code}m${text}\x1b[0m`;
  };
  const commit = report.commit ? ` (commit ${report.commit.sha.slice(0, 7)}${report.commit.dirty ? ', uncommitted changes' : ''})` : '';
  const out = [`  PledgeStack compliance report: ${report.app}${report.version ? ` ${report.version}` : ''}${commit}`, ''];
  const titleWidth = Math.max(...SECTION_ORDER.map((id) => report.sections[id].title.length)) + 2;
  const summaryWidth = Math.min(52, Math.max(...SECTION_ORDER.map((id) => report.sections[id].summary.length)) + 2);
  for (const id of SECTION_ORDER) {
    const s = report.sections[id];
    out.push(`  ${s.title.padEnd(titleWidth)}${s.summary.padEnd(summaryWidth)}${paint(s.status, `${MARK[s.status]} ${s.verdict}`)}`);
  }
  const listed = SECTION_ORDER.flatMap((id) => report.sections[id].findings).filter((f) => f.level !== 'info');
  if (listed.length) {
    out.push('');
    for (const f of listed) out.push(`  ${paint(f.level === 'error' ? 'fail' : 'warn', f.level === 'error' ? '✖' : '⚠')} ${f.code}: ${f.message}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''}`);
  }
  const { errors, warnings } = report.counts;
  out.push('', `  ${errors || warnings ? `${plural(errors, 'error')}, ${plural(warnings, 'warning')}.` : 'No errors or warnings.'}`);
  return out;
}
