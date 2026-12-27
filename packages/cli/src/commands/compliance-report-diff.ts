/**
 * `pledge report --diff <ref>`: what changed, for security, between a git
 * ref and the working tree. A reviewer reads this instead of the whole
 * report: a new action without a permission, a role that gained a grant, a
 * new outbound host, a field that lost its encryption.
 *
 * Two kinds of output:
 *
 * - findings that are new, or resolved, since the base (the report's own
 *   findings, matched by section, code and message: moving code is not a
 *   change);
 * - changes to the facts behind the sections, which may not be findings at
 *   all (an action that changed permission, a route that left a
 *   middleware). A change that removes or loosens a protection is marked
 *   `weakens`, so it is reviewed first.
 *
 * The exit code follows the new findings only: a pull request fails for the
 * errors it adds (and with --strict, the warnings), not for older ones.
 */
import type { AccessEntry, AccessInventory, RoleGrants } from './access-inventory';
import type { AuditFinding } from './audit';
import { diffCapabilityLocks, type CapabilityLock } from './capability-diff';
import { SECTION_ORDER, type ComplianceReport, type ReportFinding, type SectionId } from './compliance-report';
import type { PiiFlow } from './pii-flow';
import type { ManifestField, ManifestHost } from './privacy-manifest';
import type { QualifyRule } from './qualify';

export const DIFF_SCHEMA = 'pledge-report-diff/v1';

export interface ReportChange {
  kind: 'added' | 'removed' | 'changed';
  /** Removes or loosens a protection, or widens access: review it first. */
  weakens: boolean;
  text: string;
  file?: string;
  line?: number;
}

export interface ReportDiff {
  schema: typeof DIFF_SCHEMA;
  app: string;
  /** `ref` is the git ref, or for `--against` the signed report's file; `digest` is that report's digest. */
  base: { ref: string; sha: string | null; digest?: string };
  head: { sha: string | null; dirty: boolean };
  changes: Record<SectionId, ReportChange[]>;
  /** Findings in the head report that the base did not have. */
  newFindings: ReportFinding[];
  /** Findings the base had that are gone. */
  resolvedFindings: ReportFinding[];
  counts: { newErrors: number; newWarnings: number; resolved: number; changes: number; weakening: number };
}

export interface DiffInputs {
  base: ComplianceReport;
  head: ComplianceReport;
  ref: string;
  /** Digest of the base report, when it is a signed report.json (`--against`). */
  baseDigest?: string;
  /** Capability locks as committed at the ref and in the working tree (null when absent). */
  baseLock?: CapabilityLock | null;
  headLock?: CapabilityLock | null;
}

const list = (xs: readonly string[]) => (xs.length ? xs.join(', ') : 'none');

/** Keyed comparison: what only `head` has, only `base` has, and pairs present in both. */
function byKey<T>(base: readonly T[], head: readonly T[], key: (t: T) => string) {
  const b = new Map(base.map((t) => [key(t), t]));
  const h = new Map(head.map((t) => [key(t), t]));
  return {
    added: [...h].filter(([k]) => !b.has(k)).map(([, v]) => v),
    removed: [...b].filter(([k]) => !h.has(k)).map(([, v]) => v),
    both: [...h].filter(([k]) => b.has(k)).map(([k, v]) => [b.get(k)!, v] as [T, T]),
  };
}

const setDiff = (a: readonly string[], b: readonly string[]) => ({ gained: b.filter((x) => !a.includes(x)), lost: a.filter((x) => !b.includes(x)) });

// ── Access control ──────────────────────────────────────────────────────

function guardText(e: AccessEntry): string {
  if (e.permissions.length) return `permission ${e.permissions.join(', ')}`;
  if (e.authenticated) return 'sign-in only';
  if (e.signature) return 'signature check';
  if (e.publicReason) return `public on purpose (${e.publicReason})`;
  return 'no guard';
}

function accessChanges(base: AccessInventory, head: AccessInventory): ReportChange[] {
  const out: ReportChange[] = [];
  const key = (e: AccessEntry) => `${e.kind} ${e.name}`;
  const { added, removed, both } = byKey(base.entries, head.entries, key);
  for (const e of added) {
    const open = !e.authenticated && !e.signature;
    out.push({ kind: 'added', weakens: open, text: `new ${e.kind} ${e.name}: ${guardText(e)}`, file: e.file, line: e.line });
  }
  for (const e of removed) out.push({ kind: 'removed', weakens: false, text: `${e.kind} ${e.name} removed`, file: e.file });
  for (const [b, h] of both) {
    const at = { file: h.file, line: h.line };
    const name = `${h.kind} ${h.name}`;
    const perms = setDiff(b.permissions, h.permissions);
    if (perms.gained.length || perms.lost.length) {
      out.push({ kind: 'changed', weakens: perms.lost.length > 0, text: `${name}: permission ${list(b.permissions)} → ${list(h.permissions)}`, ...at });
    }
    const flag = (label: string, was: boolean | undefined, now: boolean | undefined, weakensWhenLost = true) => {
      if (!!was === !!now) return;
      out.push({ kind: 'changed', weakens: weakensWhenLost ? !!was && !now : !was && !!now, text: `${name}: ${label} ${was ? 'yes' : 'no'} → ${now ? 'yes' : 'no'}`, ...at });
    };
    flag('sign-in check', b.authenticated, h.authenticated);
    flag('signature check', b.signature, h.signature);
    flag('tenant-scoped', b.tenantScoped, h.tenantScoped);
    flag('covered by middleware', b.middleware, h.middleware);
    if (h.kind === 'action') {
      flag('audited', b.audited, h.audited);
      flag('step-up', b.stepUp, h.stepUp);
      flag('confirmation', b.confirm, h.confirm);
      flag('replay protection', b.replay, h.replay);
    }
    if (b.publicReason !== h.publicReason) {
      out.push({ kind: 'changed', weakens: !b.publicReason, text: `${name}: ${h.publicReason ? `marked PUBLIC (${h.publicReason})` : 'no longer marked PUBLIC'}`, ...at });
    }
  }
  const roles = byKey(base.roles, head.roles, (r: RoleGrants) => r.role);
  for (const r of roles.added) out.push({ kind: 'added', weakens: r.grants.length > 0, text: `new role ${r.role}: ${r.grants.includes('*') ? 'everything (*)' : list(r.grants)}` });
  for (const r of roles.removed) out.push({ kind: 'removed', weakens: false, text: `role ${r.role} removed` });
  for (const [b, h] of roles.both) {
    const g = setDiff(b.grants, h.grants);
    if (g.gained.length || g.lost.length) {
      const parts = [g.gained.length ? `gains ${g.gained.join(', ')}` : '', g.lost.length ? `loses ${g.lost.join(', ')}` : ''].filter(Boolean);
      out.push({ kind: 'changed', weakens: g.gained.length > 0, text: `role ${h.role} ${parts.join(', ')}` });
    }
  }
  for (const [label, k] of [['CSRF', 'csrf'], ['rate limiting', 'rateLimit']] as const) {
    if (base.settings[k] !== head.settings[k]) out.push({ kind: 'changed', weakens: head.settings[k] === 'off', text: `${label} ${base.settings[k]} → ${head.settings[k]}` });
  }
  if (base.settings.middleware !== head.settings.middleware) {
    out.push({ kind: 'changed', weakens: !head.settings.middleware, text: `middleware ${base.settings.middleware ?? 'none'} → ${head.settings.middleware ?? 'none'}` });
  }
  return out;
}

// ── Personal data, flows, network ───────────────────────────────────────

function personalDataChanges(base: { fields?: ManifestField[]; settings?: Record<string, unknown> }, head: typeof base): ReportChange[] {
  const out: ReportChange[] = [];
  const { added, removed, both } = byKey(base.fields ?? [], head.fields ?? [], (f) => f.field);
  for (const f of added) out.push({ kind: 'added', weakens: false, text: `new personal field ${f.field} (${f.encrypted ? 'encrypted, ' : ''}kept ${f.retain ?? 'until deleted'}, purposes ${f.purposes?.join(', ') ?? 'any'})`, file: f.file });
  for (const f of removed) out.push({ kind: 'removed', weakens: false, text: `personal field ${f.field} removed or no longer marked personal`, file: f.file });
  for (const [b, h] of both) {
    if (b.encrypted !== h.encrypted) out.push({ kind: 'changed', weakens: !h.encrypted, text: `${h.field}: encrypted ${b.encrypted ? 'yes' : 'no'} → ${h.encrypted ? 'yes' : 'no'}`, file: h.file });
    if (b.retain !== h.retain) out.push({ kind: 'changed', weakens: h.retain === null, text: `${h.field}: kept ${b.retain ?? 'until deleted'} → ${h.retain ?? 'until deleted'}`, file: h.file });
    const bp = b.purposes?.join(', ') ?? 'any';
    const hp = h.purposes?.join(', ') ?? 'any';
    if (bp !== hp) {
      const widened = h.purposes === null || (b.purposes !== null && h.purposes.some((p) => !b.purposes!.includes(p)));
      out.push({ kind: 'changed', weakens: widened, text: `${h.field}: purposes ${bp} → ${hp}`, file: h.file });
    }
  }
  for (const [k, v] of Object.entries(head.settings ?? {})) {
    const was = base.settings?.[k];
    if (was !== undefined && String(was) !== String(v)) out.push({ kind: 'changed', weakens: false, text: `privacy setting ${k}: ${String(was)} → ${String(v)}` });
  }
  return out;
}

function flowChanges(base: { flows?: PiiFlow[] }, head: typeof base): ReportChange[] {
  const key = (f: PiiFlow) => `${f.field} ${f.sink} ${f.via} ${f.file}`;
  const { added, removed } = byKey(base.flows ?? [], head.flows ?? [], key);
  return [
    ...added.map((f): ReportChange => ({ kind: 'added', weakens: f.protection.startsWith('not '), text: `${f.field} can now reach ${f.sink} through ${f.via}: ${f.protection}`, file: f.file, line: f.line })),
    ...removed.map((f): ReportChange => ({ kind: 'removed', weakens: false, text: `${f.field} no longer reaches ${f.sink} through ${f.via}`, file: f.file })),
  ];
}

function networkChanges(base: { enforced?: boolean; unrestricted?: boolean; hosts?: ManifestHost[] }, head: typeof base): ReportChange[] {
  const out: ReportChange[] = [];
  const { added, removed } = byKey(base.hosts ?? [], head.hosts ?? [], (h) => h.host);
  for (const h of added) out.push({ kind: 'added', weakens: true, text: `new outbound host ${h.host} (granted by ${list(h.grantedBy)})` });
  for (const h of removed) out.push({ kind: 'removed', weakens: false, text: `outbound host ${h.host} removed` });
  if (!!base.enforced !== !!head.enforced) out.push({ kind: 'changed', weakens: !head.enforced, text: `egress allowlist enforced ${base.enforced ? 'yes' : 'no'} → ${head.enforced ? 'yes' : 'no'}` });
  if (!!base.unrestricted !== !!head.unrestricted) out.push({ kind: 'changed', weakens: !!head.unrestricted, text: `code may contact any host ${base.unrestricted ? 'yes' : 'no'} → ${head.unrestricted ? 'yes' : 'no'}` });
  return out;
}

// ── Dependencies, rules, exceptions, runtime ────────────────────────────

function dependencyChanges(baseLock: CapabilityLock | null | undefined, headLock: CapabilityLock | null | undefined, ref: string): ReportChange[] {
  if (!baseLock && !headLock) return [];
  const diff = diffCapabilityLocks(baseLock ?? { lockVersion: 1, packages: {} }, headLock ?? { lockVersion: 1, packages: {} }, ref);
  return [
    ...diff.gained.map((c): ReportChange => ({ kind: c.isNew ? 'added' : 'changed', weakens: true, text: `${c.kind} ${c.name} ${c.isNew ? 'is new and uses' : 'gains'} ${list(c.added)}${c.removed.length ? ` (loses ${c.removed.join(', ')})` : ''}` })),
    ...diff.reduced.map((c): ReportChange => ({ kind: c.added.length || !c.removed.length ? 'changed' : 'removed', weakens: false, text: `${c.kind} ${c.name} no longer uses ${list(c.removed)}` })),
  ];
}

function rulesChanges(base: { rules?: QualifyRule[] }, head: typeof base): ReportChange[] {
  if (!base.rules || !head.rules) return [];
  const { added, removed, both } = byKey(base.rules, head.rules, (r) => r.id);
  return [
    ...added.map((r): ReportChange => ({ kind: 'added', weakens: false, text: `new rule ${r.id} ${r.title} (${r.coverage}, ${r.status})` })),
    ...removed.map((r): ReportChange => ({ kind: 'removed', weakens: true, text: `rule ${r.id} ${r.title} removed` })),
    ...both
      .filter(([b, h]) => b.status !== h.status || b.coverage !== h.coverage)
      .map(([b, h]): ReportChange => ({ kind: 'changed', weakens: h.status !== 'pass' && b.status === 'pass', text: `rule ${h.id}: ${b.coverage}/${b.status} → ${h.coverage}/${h.status}` })),
  ];
}

function exceptionChanges(base: { findings?: AuditFinding[] }, head: typeof base): ReportChange[] {
  // Same identity as `pledge audit --diff`: file, what it is and its code, not its line.
  const key = (f: AuditFinding) => `${f.file}\u0000${f.kind}\u0000${f.description}\u0000${f.snippet}`;
  const { added, removed, both } = byKey(base.findings ?? [], head.findings ?? [], key);
  return [
    ...added.map((f): ReportChange => ({ kind: 'added', weakens: true, text: `new escape hatch: ${f.description}${f.justification ? ` (SAFETY: ${f.justification})` : ', no justification'}`, file: f.file, line: f.line || undefined })),
    ...removed.map((f): ReportChange => ({ kind: 'removed', weakens: false, text: `escape hatch removed: ${f.description}`, file: f.file })),
    ...both
      .filter(([b, h]) => b.justification !== h.justification)
      .map(([b, h]): ReportChange => ({ kind: 'changed', weakens: !h.justification, text: `${h.description}: justification ${b.justification ?? 'none'} → ${h.justification ?? 'none'}`, file: h.file, line: h.line || undefined })),
  ];
}

const WEAKER_VALUES = new Set(['off', 'report-only']);

function runtimeChanges(base: Record<string, unknown>, head: Record<string, unknown>): ReportChange[] {
  const out: ReportChange[] = [];
  for (const k of new Set([...Object.keys(base ?? {}), ...Object.keys(head ?? {})])) {
    const b = base?.[k];
    const h = head?.[k];
    if (k === 'optOuts') {
      const d = setDiff((b as string[]) ?? [], (h as string[]) ?? []);
      for (const o of d.gained) out.push({ kind: 'added', weakens: true, text: `new security opt-out: ${o}` });
      for (const o of d.lost) out.push({ kind: 'removed', weakens: false, text: `security opt-out removed: ${o}` });
      continue;
    }
    if (JSON.stringify(b) === JSON.stringify(h)) continue;
    const shown = (v: unknown) => (v === null || v === undefined ? 'not set' : String(v));
    out.push({ kind: 'changed', weakens: WEAKER_VALUES.has(String(h)) || (k === 'security' && h === 'standard'), text: `${k} ${shown(b)} → ${shown(h)}` });
  }
  return out;
}

// ── Assembly ────────────────────────────────────────────────────────────

function findingKey(f: ReportFinding): string {
  return `${f.section}\u0000${f.code}\u0000${f.message}\u0000${f.file ?? ''}`;
}

export function diffReports(inputs: DiffInputs): ReportDiff {
  const { base, head, ref } = inputs;
  const d = (id: SectionId) => [base.sections[id].data as never, head.sections[id].data as never] as const;
  const changes: Record<SectionId, ReportChange[]> = {
    access: accessChanges(...d('access')),
    personalData: personalDataChanges(...d('personalData')),
    dataFlows: flowChanges(...d('dataFlows')),
    network: networkChanges(...d('network')),
    dependencies: dependencyChanges(inputs.baseLock, inputs.headLock, ref),
    rules: rulesChanges(...d('rules')),
    exceptions: exceptionChanges(...d('exceptions')),
    runtime: runtimeChanges(...d('runtime')),
    build: [],
  };
  // Weakening changes first within each section.
  for (const id of SECTION_ORDER) changes[id].sort((a, b) => Number(b.weakens) - Number(a.weakens));

  // Findings are compared only where both sides could check: the base is a
  // snapshot of sources, with no build (dependencies are compared through the
  // committed locks above) and no framework test files (rules).
  const comparable = SECTION_ORDER.filter((id) => id !== 'dependencies' && base.sections[id].status !== 'skipped' && head.sections[id].status !== 'skipped');
  const all = (r: ComplianceReport) => comparable.flatMap((id) => r.sections[id].findings);
  const baseKeys = new Set(all(base).map(findingKey));
  const headKeys = new Set(all(head).map(findingKey));
  const newFindings = all(head).filter((f) => !baseKeys.has(findingKey(f)));
  const resolvedFindings = all(base).filter((f) => !headKeys.has(findingKey(f)));
  const flat = SECTION_ORDER.flatMap((id) => changes[id]);
  return {
    schema: DIFF_SCHEMA,
    app: head.app,
    base: { ref, sha: base.commit?.sha ?? null, ...(inputs.baseDigest ? { digest: inputs.baseDigest } : {}) },
    head: { sha: head.commit?.sha ?? null, dirty: head.commit?.dirty ?? false },
    changes,
    newFindings,
    resolvedFindings,
    counts: {
      newErrors: newFindings.filter((f) => f.level === 'error').length,
      newWarnings: newFindings.filter((f) => f.level === 'warning').length,
      resolved: resolvedFindings.length,
      changes: flat.length,
      weakening: flat.filter((c) => c.weakens).length,
    },
  };
}

/** The command that produced the diff. */
const command = (diff: ReportDiff) => `pledge report ${diff.base.digest ? '--against' : '--diff'} ${diff.base.ref}`;

/** The capabilities a report saw its dependencies use (the dependencies section's data), as a lock. */
export function reportCapabilities(report: ComplianceReport): CapabilityLock | null {
  const packages = (report.sections.dependencies?.data as { packages?: Record<string, string[]> } | undefined)?.packages;
  return packages && typeof packages === 'object' ? { lockVersion: 1, packages } : null;
}

/** Exit code of `pledge report --diff`: 1 for new errors, or new warnings with `strict`. */
export function diffExitCode(diff: ReportDiff, strict = false): number {
  return diff.counts.newErrors || (strict && diff.counts.newWarnings) ? 1 : 0;
}

// ── Output ──────────────────────────────────────────────────────────────

const SECTION_TITLES: Record<SectionId, string> = {
  access: 'Access control', personalData: 'Personal data', dataFlows: 'Data flows', network: 'Network', dependencies: 'Dependencies',
  rules: 'Security rules', exceptions: 'Exceptions', runtime: 'Runtime', build: 'Build',
};
const where = (c: { file?: string; line?: number }) => (c.file ? `${c.file}${c.line ? `:${c.line}` : ''}` : '');
const mark = (c: ReportChange) => (c.weakens ? '⚠' : c.kind === 'added' ? '+' : c.kind === 'removed' ? '−' : '~');
const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;

function headline(diff: ReportDiff): string {
  const { newErrors, newWarnings, resolved, changes, weakening } = diff.counts;
  return `${n(changes, 'change')} (${weakening} weakening), ${n(newErrors, 'new error')}, ${n(newWarnings, 'new warning')}, ${resolved} resolved`;
}

/** The terminal output. */
export function formatDiffSummary(diff: ReportDiff): string[] {
  const out = [`  ${command(diff)}${diff.base.sha ? ` (${diff.base.sha.slice(0, 7)})` : ''}: ${diff.app}`, `    ${headline(diff)}`];
  for (const id of SECTION_ORDER) {
    if (!diff.changes[id].length) continue;
    out.push('', `  ${SECTION_TITLES[id]}`);
    for (const c of diff.changes[id]) out.push(`    ${mark(c)} ${c.text}${c.file ? ` (${where(c)})` : ''}`);
  }
  const shown = diff.newFindings.filter((f) => f.level !== 'info');
  if (shown.length) {
    out.push('', '  New findings');
    for (const f of shown) out.push(`    ${f.level === 'error' ? '✖' : '⚠'} ${f.code}: ${f.message}${f.file ? ` (${where(f)})` : ''}`);
  }
  if (diff.resolvedFindings.length) {
    out.push('', '  Resolved');
    for (const f of diff.resolvedFindings) out.push(`    ✓ ${f.code}: ${f.message}`);
  }
  if (!diff.counts.changes && !shown.length && !diff.resolvedFindings.length) out.push('', '    No security-relevant change.');
  return out;
}

/** Marker a CI job can search for to update its comment in place instead of posting a new one. */
export const DIFF_COMMENT_MARKER = '<!-- pledge-report-diff -->';

function md(s: string): string {
  return s.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').replace(/([<>])/g, '\\$1');
}
const mdCode = (s: string) => (s ? `\`${s.replace(/`/g, "'").replace(/\|/g, '\\|')}\`` : '');

/** The pull-request comment. */
export function renderDiffMarkdown(diff: ReportDiff): string {
  const out = [
    DIFF_COMMENT_MARKER,
    `### Security changes since \`${md(diff.base.ref)}\``,
    '',
    `**${md(headline(diff))}.** Weakening changes remove or loosen a protection: review them first.`,
    '',
  ];
  const weakening = SECTION_ORDER.flatMap((id) => diff.changes[id].filter((c) => c.weakens).map((c) => ({ id, c })));
  if (weakening.length) {
    out.push('#### Needs review', '', '| Section | Change | Where |', '|---|---|---|');
    for (const { id, c } of weakening) out.push(`| ${SECTION_TITLES[id]} | ${md(c.text)} | ${mdCode(where(c))} |`);
    out.push('');
  }
  const findings = diff.newFindings.filter((f) => f.level !== 'info');
  if (findings.length) {
    out.push('#### New findings', '', '| Level | Section | Finding | Where |', '|---|---|---|---|');
    for (const f of findings) out.push(`| ${f.level} | ${SECTION_TITLES[f.section]} | ${mdCode(f.code)} ${md(f.message)} | ${mdCode(where(f))} |`);
    out.push('');
  }
  const other = SECTION_ORDER.flatMap((id) => diff.changes[id].filter((c) => !c.weakens).map((c) => ({ id, c })));
  if (other.length) {
    out.push(`<details><summary>Other changes (${other.length})</summary>`, '', '| Section | Change | Where |', '|---|---|---|');
    for (const { id, c } of other) out.push(`| ${SECTION_TITLES[id]} | ${mark(c)} ${md(c.text)} | ${mdCode(where(c))} |`);
    out.push('', '</details>', '');
  }
  if (diff.resolvedFindings.length) {
    out.push(`<details><summary>Resolved (${diff.resolvedFindings.length})</summary>`, '');
    for (const f of diff.resolvedFindings) out.push(`- ${mdCode(f.code)} ${md(f.message)}`);
    out.push('', '</details>', '');
  }
  if (!diff.counts.changes && !findings.length && !diff.resolvedFindings.length) out.push('No security-relevant change.', '');
  out.push(`<sub>\`${md(command(diff))}\`${diff.base.digest ? ` · signed ${md(diff.base.digest.slice(0, 19))}…` : ''}${diff.base.sha ? ` · base ${diff.base.sha.slice(0, 7)}` : ''}${diff.head.sha ? ` · head ${diff.head.sha.slice(0, 7)}${diff.head.dirty ? ' + uncommitted changes' : ''}` : ''}</sub>`);
  return `${out.join('\n')}\n`;
}
