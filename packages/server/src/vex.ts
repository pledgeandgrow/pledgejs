/**
 * VEX for each built app (OpenVEX 0.2.0, https://openvex.dev).
 *
 * An SBOM says what is in the build. A scanner then reports every known
 * vulnerability in those packages, and most do not apply: the vulnerable
 * function is never called, or the code never reaches the browser. A VEX
 * document is where the app's maintainers state, per vulnerability, whether
 * the product is affected and why. Scanners (Trivy, Grype) read it and stop
 * reporting what was assessed.
 *
 * The statements are written by people, in `security/vex.json`:
 *
 *   { "statements": [
 *       { "vulnerability": "CVE-2026-1234", "package": "left-pad",
 *         "status": "not_affected",
 *         "justification": "vulnerable_code_not_in_execute_path",
 *         "note": "Only padStart is used; the flaw is in padEnd." } ] }
 *
 * `pledge build` checks them against the SBOM and writes
 * `<outDir>/vex.openvex.json` next to it. It refuses what would make the
 * document misleading: a statement about a package that is not in the
 * build, `not_affected` without a justification, `affected` without an
 * action. Nothing here decides that a vulnerability does not apply; it only
 * keeps the record honest and in step with the build.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildTimestamp, type SBOMComponent, type SBOMDocument } from './supply-chain';

export const VEX_STATEMENTS_FILE = 'security/vex.json';
export const VEX_OUTPUT_FILE = 'vex.openvex.json';
export const OPENVEX_CONTEXT = 'https://openvex.dev/ns/v0.2.0';

export type VexStatus = 'not_affected' | 'affected' | 'fixed' | 'under_investigation';

/** The OpenVEX justifications for `not_affected`. */
export const VEX_JUSTIFICATIONS = [
  'component_not_present',
  'vulnerable_code_not_present',
  'vulnerable_code_not_in_execute_path',
  'vulnerable_code_cannot_be_controlled_by_adversary',
  'inline_mitigations_already_exist',
] as const;
export type VexJustification = (typeof VEX_JUSTIFICATIONS)[number];

export interface VexStatementInput {
  /** CVE, GHSA or other advisory id. */
  vulnerability: string;
  /** npm package name; every version of it in the build is covered unless `version` is given. */
  package: string;
  version?: string;
  status: VexStatus;
  justification?: VexJustification;
  /** Why the status holds (`impact_statement`). Required for `not_affected`. */
  note?: string;
  /** What users should do (`action_statement`). Required for `affected`. */
  action?: string;
}

export interface OpenVexStatement {
  vulnerability: { name: string };
  products: Array<{ '@id': string }>;
  status: VexStatus;
  justification?: VexJustification;
  impact_statement?: string;
  action_statement?: string;
  timestamp: string;
}

export interface OpenVexDocument {
  '@context': typeof OPENVEX_CONTEXT;
  '@id': string;
  author: string;
  timestamp: string;
  version: number;
  tooling: string;
  statements: OpenVexStatement[];
}

export class VexError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`VEX statements are not valid:\n  - ${problems.join('\n  - ')}`);
    this.name = 'VexError';
    this.problems = problems;
  }
}

const VULN_RE = /^(CVE-\d{4}-\d{4,}|GHSA(-[23456789cfghjmpqrvwx]{4}){3}|[A-Z][A-Z0-9]*-[A-Za-z0-9-]{1,60})$/;
const STATUSES: VexStatus[] = ['not_affected', 'affected', 'fixed', 'under_investigation'];

/** Parses and validates `security/vex.json` content. Throws `VexError` listing every problem. */
export function parseVexStatements(text: string): VexStatementInput[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new VexError([`not valid JSON: ${e instanceof Error ? e.message : String(e)}`]);
  }
  const list = (raw as { statements?: unknown })?.statements;
  if (!Array.isArray(list)) throw new VexError(['expected { "statements": [ … ] }']);
  const problems: string[] = [];
  const seen = new Set<string>();
  const out: VexStatementInput[] = [];
  list.forEach((s: Record<string, unknown>, i) => {
    const at = `statements[${i}]`;
    if (!s || typeof s !== 'object') { problems.push(`${at}: must be an object`); return; }
    const before = problems.length;
    if (typeof s.vulnerability !== 'string' || !VULN_RE.test(s.vulnerability)) problems.push(`${at}: "vulnerability" must be an advisory id such as CVE-2026-1234 or GHSA-xxxx-xxxx-xxxx`);
    if (typeof s.package !== 'string' || !s.package.trim()) problems.push(`${at}: "package" must name an npm package`);
    if (s.version !== undefined && (typeof s.version !== 'string' || !s.version.trim())) problems.push(`${at}: "version" must be a version string`);
    if (!STATUSES.includes(s.status as VexStatus)) problems.push(`${at}: "status" must be one of ${STATUSES.join(', ')}`);
    if (s.status === 'not_affected') {
      if (!VEX_JUSTIFICATIONS.includes(s.justification as VexJustification)) problems.push(`${at}: not_affected needs a "justification" (${VEX_JUSTIFICATIONS.join(', ')})`);
      if (typeof s.note !== 'string' || s.note.trim().length < 10) problems.push(`${at}: not_affected needs a "note" saying why, in a sentence`);
    } else if (s.justification !== undefined) problems.push(`${at}: "justification" is only for not_affected`);
    if (s.status === 'affected' && (typeof s.action !== 'string' || !s.action.trim())) problems.push(`${at}: affected needs an "action" (what users should do)`);
    const key = `${String(s.vulnerability)}|${String(s.package)}|${String(s.version ?? '*')}`;
    if (seen.has(key)) problems.push(`${at}: duplicate statement for ${s.vulnerability} / ${s.package}`);
    seen.add(key);
    if (problems.length === before) out.push(s as unknown as VexStatementInput);
  });
  if (problems.length) throw new VexError(problems);
  return out;
}

function componentPurl(c: SBOMComponent): string {
  return c.purl ?? `pkg:npm/${c.name}@${c.version}`;
}

export interface GenerateVexOptions {
  /** Who makes the statements (a person, team or organisation). */
  author: string;
  /** Defaults to the reproducible build timestamp (SOURCE_DATE_EPOCH). */
  timestamp?: string;
  version?: number;
}

/**
 * Builds the OpenVEX document for a build. Every statement must match at
 * least one component of the SBOM; a statement about something that is not
 * in the build throws (use `component_not_present` only for a package a
 * scanner reports by mistake, and name it in the SBOM's terms).
 */
export function generateVex(sbom: Pick<SBOMDocument, 'components' | 'serialNumber'>, statements: readonly VexStatementInput[], options: GenerateVexOptions): OpenVexDocument {
  if (!options.author?.trim()) throw new VexError(['an author is required (who is making these statements)']);
  const timestamp = options.timestamp ?? buildTimestamp();
  const problems: string[] = [];
  const out: OpenVexStatement[] = [];
  for (const s of statements) {
    const matches = sbom.components.filter((c) => c.name === s.package && (s.version === undefined || c.version === s.version));
    if (matches.length === 0) {
      problems.push(`${s.vulnerability}: ${s.package}${s.version ? `@${s.version}` : ''} is not in the build (remove the statement, or fix the name or version)`);
      continue;
    }
    out.push({
      vulnerability: { name: s.vulnerability },
      products: matches.map((c) => ({ '@id': componentPurl(c) })).sort((a, b) => a['@id'].localeCompare(b['@id'])),
      status: s.status,
      ...(s.justification ? { justification: s.justification } : {}),
      ...(s.note ? { impact_statement: s.note } : {}),
      ...(s.action ? { action_statement: s.action } : {}),
      timestamp,
    });
  }
  if (problems.length) throw new VexError(problems);
  out.sort((a, b) => a.vulnerability.name.localeCompare(b.vulnerability.name) || a.products[0]['@id'].localeCompare(b.products[0]['@id']));
  // Content-addressed id: the same statements about the same build give the same document.
  const digest = createHash('sha256').update(JSON.stringify([sbom.serialNumber, out.map(({ timestamp: _t, ...rest }) => rest)])).digest('hex');
  return {
    '@context': OPENVEX_CONTEXT,
    '@id': `https://openvex.dev/docs/public/vex-${digest}`,
    author: options.author.trim(),
    timestamp,
    version: options.version ?? 1,
    tooling: 'pledgestack',
    statements: out,
  };
}

export interface WriteVexResult {
  /** Path of the written document, or null when the app has no statements file. */
  path: string | null;
  statements: number;
}

/**
 * Reads `<rootDir>/security/vex.json` and writes `<outDir>/vex.openvex.json`
 * for the SBOM at `sbomPath`. No statements file: nothing is written.
 */
export function writeVex(rootDir: string, outDir: string, sbomPath: string, options: Partial<GenerateVexOptions> = {}): WriteVexResult {
  const source = join(rootDir, VEX_STATEMENTS_FILE);
  if (!existsSync(source)) return { path: null, statements: 0 };
  const statements = parseVexStatements(readFileSync(source, 'utf-8'));
  const sbom = JSON.parse(readFileSync(sbomPath, 'utf-8')) as SBOMDocument;
  let author = options.author;
  if (!author) {
    const raw = JSON.parse(readFileSync(source, 'utf-8')) as { author?: unknown };
    if (typeof raw.author === 'string') author = raw.author;
  }
  if (!author) throw new VexError([`${VEX_STATEMENTS_FILE} needs an "author" (who is making these statements)`]);
  const doc = generateVex(sbom, statements, { ...options, author });
  const path = join(outDir, VEX_OUTPUT_FILE);
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
  return { path, statements: doc.statements.length };
}
