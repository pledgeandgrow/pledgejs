/**
 * `pledge privacy`: the privacy manifest.
 *
 * A factual, generated answer to "what personal data does this app store,
 * for how long, for what, and who does it talk to?". It is built from what
 * the framework already enforces, not from a questionnaire:
 *
 * - every kit schema field marked `.pii()` or `.encrypted()`, with its
 *   `.retain()` period and its `.purpose()` list;
 * - every host the app may contact: `net:<host>` capabilities in
 *   `pledge.config.ts` and in route files, and `egress.allow`. The egress
 *   allowlist refuses any other host at run time, so the list is complete
 *   whenever egress is enforced;
 * - where personal fields can flow (the `pledge qualify` PII flow report);
 * - the privacy-relevant settings (analytics, IP logging, GPC).
 *
 * `--check` exits 1 when the manifest shows a gap: unrestricted network
 * access, personal data with no retention period or no purpose.
 *
 * The analysis is static: it reads source files, it does not run the app.
 * A schema built dynamically (not a `defineSchema('name', { … })` literal)
 * is not seen; the manifest says how many schemas it read so that is
 * visible.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import { matchBracket, objectEntries, piiFlowReport, walk, type PiiFlow } from './pii-flow';

export const PRIVACY_MANIFEST_VERSION = 1;

export interface ManifestField {
  /** `table.field` */
  field: string;
  table: string;
  name: string;
  kind: string;
  encrypted: boolean;
  /** `.retain()` period as written, or null: kept until deleted. */
  retain: string | null;
  /** `.purpose()` list, or null: no purpose limit declared. */
  purposes: string[] | null;
  file: string;
}

export interface ManifestSchema {
  table: string;
  file: string;
  tenantColumn: string | null;
  ownerColumn: string | null;
  retentionColumn: string | null;
  personalFields: number;
  totalFields: number;
}

export interface ManifestHost {
  host: string;
  /** Where the grant comes from: config keys and route files. */
  grantedBy: string[];
}

export interface PrivacyFinding {
  level: 'error' | 'warning';
  code: 'unrestricted-network' | 'egress-not-enforced' | 'no-retention' | 'no-purpose' | 'full-ip-logging' | 'gpc-off';
  message: string;
}

export interface PrivacyManifest {
  manifestVersion: typeof PRIVACY_MANIFEST_VERSION;
  generatedBy: 'pledge privacy';
  app: string;
  schemas: ManifestSchema[];
  personalData: ManifestField[];
  network: {
    /** True when some code may contact any host (`net` without a host, or egress switched off). */
    unrestricted: boolean;
    /** True when the allowlist is enforced at run time. */
    enforced: boolean;
    hosts: ManifestHost[];
  };
  flows: PiiFlow[];
  settings: {
    security: string;
    analytics: 'off' | 'configured';
    fullIpLogging: boolean;
    globalPrivacyControl: 'honoured' | 'ignored';
  };
  findings: PrivacyFinding[];
}

const KIND_RE = /\bf\s*\.\s*([a-zA-Z]+)\s*\(/;

function stringArgs(call: string): string[] {
  return [...call.matchAll(/(['"`])([^'"`]*)\1/g)].map((m) => m[2]);
}

/** Every `defineSchema('table', { … }, { … })` literal in a source text. */
export function findSchemas(src: string, file: string): Array<{ schema: ManifestSchema; fields: ManifestField[] }> {
  const out: Array<{ schema: ManifestSchema; fields: ManifestField[] }> = [];
  const re = /\bdefineSchema\s*\(\s*(['"`])([^'"`]+)\1\s*,\s*\{/g;
  for (const m of src.matchAll(re)) {
    const open = m.index! + m[0].length - 1;
    const close = matchBracket(src, open);
    const entries = objectEntries(src.slice(open + 1, close));
    const table = m[2];
    // Options: the object literal after the fields, if any.
    const rest = src.slice(close + 1, close + 400);
    const optMatch = /^\s*,\s*\{/.exec(rest);
    const options = optMatch ? rest.slice(optMatch[0].length - 1, matchBracket(rest, optMatch[0].length - 1) + 1) : '';
    const opt = (key: string) => new RegExp(`\\b${key}\\s*:\\s*(['"\`])([^'"\`]+)\\1`).exec(options)?.[2] ?? null;
    const fields: ManifestField[] = [];
    for (const [name, value] of entries) {
      const encrypted = /\.encrypted\s*\(\s*\)/.test(value);
      if (!encrypted && !/\.pii\s*\(\s*\)/.test(value)) continue;
      const retain = /\.retain\s*\(([^)]*)\)/.exec(value);
      const purpose = /\.purpose\s*\(([^)]*)\)/.exec(value);
      fields.push({
        field: `${table}.${name}`, table, name,
        kind: KIND_RE.exec(value)?.[1] ?? 'unknown',
        encrypted,
        retain: retain ? stringArgs(retain[1])[0] ?? null : null,
        purposes: purpose ? stringArgs(purpose[1]) : null,
        file,
      });
    }
    out.push({
      schema: {
        table, file,
        tenantColumn: opt('tenantColumn'), ownerColumn: opt('ownerColumn'), retentionColumn: opt('retentionColumn'),
        personalFields: fields.length, totalFields: entries.length,
      },
      fields,
    });
  }
  return out;
}

/** `export const capabilities = [...]` in a route file. */
export function routeCapabilities(src: string): string[] {
  const m = /\bexport\s+const\s+capabilities\s*=\s*\[([^\]]*)\]/.exec(src);
  return m ? stringArgs(m[1]) : [];
}

interface NetGrants { hosts: Map<string, Set<string>>; unrestrictedBy: string[] }

function addGrants(into: NetGrants, capabilities: readonly string[] | undefined, source: string): void {
  for (const c of capabilities ?? []) {
    if (c === 'net' || c === 'net:*') into.unrestrictedBy.push(source);
    else if (c.startsWith('net:')) {
      const host = c.slice(4).toLowerCase();
      if (!into.hosts.has(host)) into.hosts.set(host, new Set());
      into.hosts.get(host)!.add(source);
    }
  }
}

/** The parts of the config the manifest reads. A full `PledgeConfig` fits. */
export type ManifestConfig = Pick<PledgeConfig, 'rootDir'> & Partial<Pick<PledgeConfig, 'capabilities' | 'egress' | 'security' | 'unsafe' | 'outDir'>>;

export function buildPrivacyManifest(config: ManifestConfig, options: { appDir?: string; label?: string } = {}): PrivacyManifest {
  const root = resolve(config.rootDir);
  const appDir = options.appDir ?? join(root, 'app');
  const rel = (f: string) => relative(root, f).replace(/\\/g, '/');
  const files = existsSync(appDir) ? walk(appDir).sort() : [];

  const schemas: ManifestSchema[] = [];
  const personalData: ManifestField[] = [];
  const grants: NetGrants = { hosts: new Map(), unrestrictedBy: [] };
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    for (const s of findSchemas(src, rel(file))) {
      schemas.push(s.schema);
      personalData.push(...s.fields);
    }
    addGrants(grants, routeCapabilities(src), rel(file));
  }

  const strict = config.security === 'strict';
  const caps = config.capabilities ?? {};
  // The app default applies when nothing is configured: 'net' unless strict.
  addGrants(grants, caps.defaultApp ?? (strict ? [] : ['db', 'env', 'net']), caps.defaultApp ? 'capabilities.defaultApp' : 'capabilities.defaultApp (default)');
  addGrants(grants, caps.defaultPackage, 'capabilities.defaultPackage');
  for (const [k, v] of Object.entries(caps.modules ?? {})) addGrants(grants, v, `capabilities.modules["${k}"]`);
  for (const [k, v] of Object.entries(caps.packages ?? {})) addGrants(grants, v, `capabilities.packages["${k}"]`);
  for (const host of config.egress?.allow ?? []) addGrants(grants, [`net:${host}`], 'egress.allow');

  const egressOff = (config.unsafe as { egress?: unknown } | undefined)?.egress === false;
  const unrestricted = grants.unrestrictedBy.length > 0 || egressOff;
  // Without `egress.enforce`, the allowlist is enforced only when no code holds bare `net`.
  const enforced = !egressOff && (config.egress?.enforce === true || grants.unrestrictedBy.length === 0);

  const loose = config as { privacy?: { fullIpLogging?: boolean; analytics?: unknown; honorGpc?: boolean }; fullIpLogging?: boolean; analytics?: unknown };
  const privacy = loose.privacy ?? {};
  const fullIpLogging = (config.unsafe as { fullIpLogging?: boolean } | undefined)?.fullIpLogging === true || privacy.fullIpLogging === true || loose.fullIpLogging === true;
  const analytics = privacy.analytics || loose.analytics ? 'configured' : 'off';
  const gpc = privacy.honorGpc === false ? 'ignored' : 'honoured';

  const findings: PrivacyFinding[] = [];
  if (unrestricted) {
    findings.push({
      level: 'error', code: 'unrestricted-network',
      message: egressOff
        ? 'unsafe.egress is false: outbound requests are not restricted, so the host list below is not complete'
        : `code may contact any host (bare "net" from ${[...new Set(grants.unrestrictedBy)].join(', ')}): grant hosts one by one with net:<host>`,
    });
  } else if (!enforced) {
    findings.push({ level: 'warning', code: 'egress-not-enforced', message: 'the egress allowlist is not enforced at run time (set egress.enforce)' });
  }
  for (const f of personalData) {
    if (f.retain === null) findings.push({ level: 'warning', code: 'no-retention', message: `${f.field} has no .retain() period: it is kept until someone deletes it` });
    if (f.purposes === null) findings.push({ level: 'warning', code: 'no-purpose', message: `${f.field} has no .purpose(): any code may read it for anything` });
  }
  if (fullIpLogging) findings.push({ level: 'warning', code: 'full-ip-logging', message: 'full IP addresses are logged (unsafe.fullIpLogging)' });
  if (gpc === 'ignored') findings.push({ level: 'warning', code: 'gpc-off', message: 'the Global Privacy Control signal is ignored (honorGpc: false)' });

  return {
    manifestVersion: PRIVACY_MANIFEST_VERSION,
    generatedBy: 'pledge privacy',
    app: options.label ?? 'app',
    schemas: schemas.sort((a, b) => a.table.localeCompare(b.table)),
    personalData: personalData.sort((a, b) => a.field.localeCompare(b.field)),
    network: {
      unrestricted, enforced,
      hosts: [...grants.hosts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([host, by]) => ({ host, grantedBy: [...by].sort() })),
    },
    flows: piiFlowReport(appDir, options.label ?? 'app').flows,
    settings: { security: config.security ?? 'standard', analytics, fullIpLogging, globalPrivacyControl: gpc },
    findings,
  };
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** The manifest as a page a person can read (for a repository, a DPIA or a customer's security team). */
export function renderPrivacyManifestMarkdown(m: PrivacyManifest): string {
  const lines: string[] = [
    '# Privacy manifest', '',
    'Generated by `pledge privacy` from the source code. Do not edit: run the command again.', '',
    '## Personal data stored', '',
  ];
  if (m.personalData.length === 0) lines.push(`No field is marked \`.pii()\` or \`.encrypted()\` in the ${m.schemas.length} schema(s) read.`, '');
  else {
    lines.push('| Field | Type | Encrypted at rest | Kept for | Used for | Defined in |', '|---|---|---|---|---|---|');
    for (const f of m.personalData) {
      lines.push(`| \`${cell(f.field)}\` | ${f.kind} | ${f.encrypted ? 'yes' : 'no'} | ${f.retain ?? 'until deleted'} | ${f.purposes ? f.purposes.map(cell).join(', ') : 'not limited'} | \`${cell(f.file)}\` |`);
    }
    lines.push('');
  }
  lines.push('## Who the app talks to', '');
  if (m.network.unrestricted) lines.push('**Not restricted.** Some code may contact any host, so this list is not complete.', '');
  else lines.push(m.network.enforced ? 'Outbound requests to any other host are refused at run time.' : 'The list is declared but not enforced at run time.', '');
  if (m.network.hosts.length === 0) lines.push(m.network.unrestricted ? 'No host is granted by name.' : 'No outbound host: the app contacts nobody.', '');
  else {
    lines.push('| Host | Granted by |', '|---|---|');
    for (const h of m.network.hosts) lines.push(`| \`${cell(h.host)}\` | ${h.grantedBy.map((g) => `\`${cell(g)}\``).join(', ')} |`);
    lines.push('');
  }
  lines.push('## Where personal data can flow', '');
  if (m.flows.length === 0) lines.push('No flow of a personal field to logs, analytics, exports, email or the network was found.', '');
  else {
    lines.push('| Field | To | Through | Where | Protection |', '|---|---|---|---|---|');
    for (const f of m.flows) lines.push(`| \`${cell(f.field)}\` | ${f.sink} | \`${cell(f.via)}\` | \`${cell(f.file)}:${f.line}\` | ${cell(f.protection)} |`);
    lines.push('');
  }
  lines.push('## Settings', '',
    `- Security profile: ${m.settings.security}`,
    `- Analytics: ${m.settings.analytics}`,
    `- Full IP addresses in logs: ${m.settings.fullIpLogging ? 'yes' : 'no (truncated)'}`,
    `- Global Privacy Control: ${m.settings.globalPrivacyControl}`, '',
    '## Gaps', '');
  if (m.findings.length === 0) lines.push('None found.', '');
  else {
    for (const f of m.findings) lines.push(`- **${f.level}** (\`${f.code}\`): ${f.message}`);
    lines.push('');
  }
  lines.push(`Read ${m.schemas.length} schema(s). Schemas built at run time are not seen by this static analysis.`, '');
  return lines.join('\n');
}

export interface PrivacyCommandOptions { json?: boolean; markdown?: boolean; check?: boolean; output?: string }

export async function privacyCommand(config: ManifestConfig, options: PrivacyCommandOptions = {}): Promise<void> {
  const manifest = buildPrivacyManifest(config);
  const text = options.markdown ? renderPrivacyManifestMarkdown(manifest) : `${JSON.stringify(manifest, null, 2)}\n`;
  const toStdout = (options.json || options.markdown) && !options.output;
  if (toStdout) process.stdout.write(text);
  else {
    const outDir = typeof config.outDir === 'string' ? config.outDir : '.pledge';
    const target = resolve(config.rootDir, options.output ?? join(outDir, options.markdown ? 'privacy-manifest.md' : 'privacy-manifest.json'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
    const errors = manifest.findings.filter((f) => f.level === 'error').length;
    console.error(`  ✓ Privacy manifest written to ${relative(process.cwd(), target) || target}`);
    console.error(`    ${manifest.personalData.length} personal field(s), ${manifest.network.hosts.length} outbound host(s), ${manifest.findings.length} gap(s)${errors ? ` (${errors} error)` : ''}`);
  }
  if (options.check && manifest.findings.length) {
    for (const f of manifest.findings) console.error(`  ${f.level === 'error' ? '✖' : '⚠'} ${f.code}: ${f.message}`);
    process.exitCode = 1;
  }
}
