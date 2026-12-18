/**
 * `pledge report`: the compliance report (docs/design/compliance-report.md).
 *
 *   pledge report                     summary, and .pledge/report/report.{json,md,html}
 *   pledge report --json              the JSON to stdout
 *   pledge report --markdown          the Markdown to stdout
 *   pledge report --output <file>     the JSON there, with .md and .html beside it
 *   pledge report --strict            exit 1 on warnings too (CI)
 *   pledge report --run               run the security-rule tests (framework repo only)
 *   pledge report --diff <ref>        only what changed since a git ref: .pledge/report/diff.{json,md};
 *                                     --markdown prints the pull-request comment; exit 1 on new errors
 *
 *   pledge report --against <file>    what changed since a signed report.json (--digest checks it is the signed one)
 *
 *   pledge report attest              after pledge build: bind report.json (--output <file>) to the build,
 *                                     in <outDir>/__pledge__/attestation.json (signed with PLEDGE_BUILD_SIGN_KEY)
 *   pledge report verify [dir]        check a deployed build against its attestation (--digest <signed digest>)
 *
 *   pledge report build               client JS per route, what each route loads and the size history
 *                                     (.pledge/report/build.{json,html}; history from .pledge-cache/build-history.json)
 *
 *   pledge report access              the access-control section alone (.pledge/report/access.json)
 *   pledge report access --markdown   as Markdown (stdout, or --output <file>)
 *   pledge report access --check      exit 1 on warnings too
 *
 * Exit 1 on any error finding. The sections come from the existing commands
 * (`pledge privacy`, `pledge qualify`, `pledge audit`, `pledge audit
 * capabilities`), which keep working on their own; see compliance-report.ts.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { createMatcher } from 'pledgestack-server';
import { resolveRoutes, scanAppDir } from 'pledgestack-core';
import type { PledgeConfig } from 'pledgestack-shared';
import { buildAccessInventory, formatAccessSummary, renderAccessMarkdown, routeInfos, type AccessInventory } from './access-inventory';
import { buildComplianceReport, formatReportSummary, gitCommit, reportExitCode, REPORT_SCHEMA, type ComplianceReport } from './compliance-report';
import { checkDeployed, writeAttestation } from './attestation';
import { renderReportHtml, renderReportMarkdown, reportDigest } from './compliance-report-render';
import { diffExitCode, diffReports, formatDiffSummary, renderDiffMarkdown, reportCapabilities, type ReportDiff } from './compliance-report-diff';
import { snapshotRef } from './audit';
import { CAPABILITY_LOCK_FILE, parseCapabilityLock, type CapabilityLock } from './capability-diff';

export interface ReportCommandOptions {
  json?: boolean;
  markdown?: boolean;
  /** `report access`: fail on warnings. Same as `strict`. */
  check?: boolean;
  strict?: boolean;
  /** Run the security-rule tests (framework repo only). */
  run?: boolean;
  /** Compare with this git ref. */
  diff?: string;
  /** Compare with this signed report.json. */
  against?: string;
  /** The digest the reviewer signed (sha256:<hex>). */
  digest?: string;
  /** `pledge report verify <dir>`. */
  target?: string;
  /** `pledge report verify --url`: check a live site from outside. */
  url?: string;
  /** `--key <hex>`: the public key the attestation must be signed with. */
  key?: string;
  /** Also write the findings as SARIF 2.1.0 to this file. */
  sarif?: string;
  /** `report access`: also write the inventory as OpenAPI 3.1 to this file. */
  openapi?: string;
  output?: string;
}

export async function accessInventoryFor(config: PledgeConfig): Promise<AccessInventory> {
  const appDir = resolve(config.rootDir, config.appDir ?? 'app');
  const routes = existsSync(appDir) ? resolveRoutes(await scanAppDir(appDir), config) : [];
  return buildAccessInventory(
    { rootDir: config.rootDir, appDir: config.appDir, csrf: config.csrf === false || config.unsafe?.csrf === false ? false : undefined, rateLimit: config.rateLimit, outDir: config.outDir },
    routeInfos(routes),
    createMatcher,
  );
}

export async function complianceReportFor(config: PledgeConfig, options: { run?: boolean } = {}): Promise<ComplianceReport> {
  return buildComplianceReport({ config, access: await accessInventoryFor(config) }, { runRules: options.run });
}

function write(config: PledgeConfig, output: string | undefined, fallback: string, text: string): string {
  const outDir = typeof config.outDir === 'string' ? config.outDir : '.pledge';
  const target = resolve(config.rootDir, output ?? join(outDir, 'report', fallback));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
  return target;
}

const shown = (target: string) => relative(process.cwd(), target) || target;

export async function reportCommand(section: string | undefined, config: PledgeConfig, options: ReportCommandOptions = {}): Promise<number> {
  const strict = !!(options.strict || options.check);
  if (section === undefined && options.diff) return reportDiffCommand(config, () => reportDiffFor(config, options.diff!, { run: options.run }), options, strict);
  if (section === undefined && options.against) {
    const against = options.against;
    return reportDiffCommand(config, () => reportAgainstFor(config, against, { run: options.run, digest: options.digest }), options, strict);
  }
  if (section === 'attest') return attestCommand(config, options);
  if (section === 'build') return buildReportCommand(config, options);
  if (section === 'verify') return options.url ? verifyUrlCommand(options) : verifyCommand(config, options);
  if (section === undefined) {
    const report = await complianceReportFor(config, { run: options.run });
    const json = `${JSON.stringify(report, null, 2)}\n`;
    const digest = reportDigest(json);
    if ((options.json || options.markdown) && !options.output) {
      process.stdout.write(options.markdown ? renderReportMarkdown(report, digest) : json);
    } else {
      const stem = write(config, options.output, 'report.json', json).replace(/\.json$/i, '');
      write(config, `${stem}.md`, '', renderReportMarkdown(report, digest));
      const html = shown(write(config, `${stem}.html`, '', renderReportHtml(report, digest)));
      for (const line of formatReportSummary(report, { color: !!process.stderr.isTTY && !process.env.NO_COLOR })) console.error(line);
      console.error(`  Report: ${html} (also .json, .md) · ${digest.slice(0, 19)}…`);
    }
    if (options.sarif) {
      const { reportSarif } = await import('./sarif');
      writeFileSync(resolve(options.sarif), `${JSON.stringify(reportSarif(report, gitPrefix(config)), null, 2)}\n`);
      console.error(`  SARIF: ${shown(resolve(options.sarif))}`);
    }
    return reportExitCode(report, strict);
  }

  if (section !== 'access') {
    console.error(`  Unknown report section: ${section}. Sections: access, attest, verify. Without a section, pledge report writes the whole report.`);
    return 1;
  }
  const inv = await accessInventoryFor(config);
  if (options.openapi) {
    const { accessOpenApi } = await import('./sarif');
    writeFileSync(resolve(options.openapi), `${JSON.stringify(accessOpenApi(inv, config.siteUrl), null, 2)}\n`);
    console.error(`  OpenAPI: ${shown(resolve(options.openapi))} (import it in Burp Suite, ZAP or Postman)`);
  }
  const text = options.markdown ? renderAccessMarkdown(inv) : `${JSON.stringify(inv, null, 2)}\n`;
  if ((options.json || options.markdown) && !options.output) {
    process.stdout.write(text);
  } else {
    const where = shown(write(config, options.output, options.markdown ? 'access.md' : 'access.json', text));
    for (const line of formatAccessSummary(inv)) console.error(line);
    console.error(`    Written to ${where}`);
  }
  const blocking = inv.findings.filter((f) => f.level === 'error' || (strict && f.level === 'warning'));
  return blocking.length ? 1 : 0;
}

const MIDDLEWARE_FILES = ['middleware.ts', 'middleware.js', 'middleware.mts', 'middleware.mjs'];

function readLock(path: string): CapabilityLock | null {
  return existsSync(path) ? parseCapabilityLock(readFileSync(path, 'utf8')) : null;
}

function refSha(rootDir: string, ref: string): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/** The report of the app as it is at `ref`, and the report of the working tree, compared. */
export async function reportDiffFor(config: PledgeConfig, ref: string, options: { run?: boolean } = {}): Promise<ReportDiff> {
  const rootDir = resolve(config.rootDir);
  // Inside the app, so the base config resolves the app's node_modules; a fresh
  // name each run, so a cached config module is never reused. Every scanner
  // skips the output folder, so the snapshot never shows up in the head report.
  const outDir = typeof config.outDir === 'string' ? config.outDir : '.pledge';
  const snapshot = join(rootDir, outDir, `report-base-${process.pid}-${Date.now().toString(36)}`);
  rmSync(snapshot, { recursive: true, force: true });
  mkdirSync(snapshot, { recursive: true });
  try {
    snapshotRef(rootDir, ref, snapshot, [config.appDir ?? 'app', 'package.json', CAPABILITY_LOCK_FILE, ...MIDDLEWARE_FILES]);
    const { loadConfig } = await import('../config-loader');
    let baseConfig: PledgeConfig;
    try {
      baseConfig = await loadConfig(snapshot);
    } catch (e) {
      console.error(`  ⚠ The config at ${ref} could not be loaded (${(e as Error).message.split('\n')[0]}); the base is compared with today's config.`);
      baseConfig = { ...config };
    }
    baseConfig = { ...baseConfig, rootDir: snapshot, appDir: baseConfig.appDir ?? config.appDir, outDir };
    const base = { ...(await complianceReportFor(baseConfig)), commit: { sha: refSha(rootDir, ref) ?? ref, dirty: false } };
    const head = await complianceReportFor(config, { run: options.run });
    return diffReports({ base, head, ref, baseLock: readLock(join(snapshot, CAPABILITY_LOCK_FILE)), headLock: readLock(join(rootDir, CAPABILITY_LOCK_FILE)) });
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

async function reportDiffCommand(config: PledgeConfig, build: () => Promise<ReportDiff>, options: ReportCommandOptions, strict: boolean): Promise<number> {
  let diff: ReportDiff;
  try {
    diff = await build();
  } catch (e) {
    console.error(`  ✖ ${(e as Error).message}`);
    return 2;
  }
  const json = `${JSON.stringify(diff, null, 2)}\n`;
  if ((options.json || options.markdown) && !options.output) {
    process.stdout.write(options.markdown ? renderDiffMarkdown(diff) : json);
  } else {
    const stem = write(config, options.output, 'diff.json', json).replace(/\.json$/i, '');
    const mdPath = shown(write(config, `${stem}.md`, '', renderDiffMarkdown(diff)));
    for (const line of formatDiffSummary(diff)) console.error(line);
    console.error(`\n  Pull-request comment: ${mdPath} (also .json)`);
  }
  return diffExitCode(diff, strict);
}

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

function readSignedReport(path: string, digest: string | undefined): { report: ComplianceReport; digest: string } {
  if (!existsSync(path)) throw new Error(`no report at ${shown(path)}: run \`pledge report\` first`);
  const json = readFileSync(path, 'utf8');
  const actual = reportDigest(json);
  if (digest !== undefined) {
    if (!DIGEST_RE.test(digest.trim().toLowerCase())) throw new Error('--digest must be sha256:<64 hex digits>, as report.html shows it');
    if (digest.trim().toLowerCase() !== actual) throw new Error(`${shown(path)} is not the signed report: its digest is ${actual}, the signed one is ${digest.trim()}`);
  }
  let report: ComplianceReport;
  try {
    report = JSON.parse(json) as ComplianceReport;
  } catch (e) {
    throw new Error(`${shown(path)} is not JSON: ${(e as Error).message}`);
  }
  if (report.schema !== REPORT_SCHEMA || typeof report.sections !== 'object' || report.sections === null) throw new Error(`${shown(path)} is not a ${REPORT_SCHEMA} report`);
  return { report, digest: actual };
}

/** What changed, for security, since a signed report.json. */
export async function reportAgainstFor(config: PledgeConfig, path: string, options: { run?: boolean; digest?: string } = {}): Promise<ReportDiff> {
  const signed = readSignedReport(resolve(config.rootDir, path), options.digest);
  const head = await complianceReportFor(config, { run: options.run });
  // The reports carry the capabilities each saw its dependencies use.
  return diffReports({ base: signed.report, head, ref: path, baseDigest: signed.digest, baseLock: reportCapabilities(signed.report), headLock: reportCapabilities(head) });
}

const outDirOf = (config: PledgeConfig) => resolve(config.rootDir, typeof config.outDir === 'string' ? config.outDir : '.pledge');

function attestCommand(config: PledgeConfig, options: ReportCommandOptions): number {
  const outDir = outDirOf(config);
  try {
    const { report, digest } = readSignedReport(resolve(config.rootDir, options.output ?? join(outDir, 'report', 'report.json')), options.digest);
    const now = gitCommit(resolve(config.rootDir));
    if (report.commit && now && report.commit.sha !== now.sha) {
      throw new Error(`the report describes commit ${report.commit.sha.slice(0, 7)}, the working tree is at ${now.sha.slice(0, 7)}: run \`pledge report\` again for this build`);
    }
    const a = writeAttestation(outDir, report, digest);
    console.error(`  ✓ Attested build ${a.build.digest.slice(0, 19)}… (${a.build.files} files) with report ${digest.slice(0, 19)}…`);
    console.error(a.signature ? `    signed by ${a.publicKey!.slice(0, 16)}…` : '    unsigned: set PLEDGE_BUILD_SIGN_KEY to sign it (without a signature it proves consistency, not origin)');
    if (report.commit?.dirty) console.error('  ⚠ The report was made with uncommitted changes: the commit alone does not reproduce it.');
    if (report.counts.errors) console.error(`  ⚠ The attested report has ${report.counts.errors} error finding${report.counts.errors === 1 ? '' : 's'}.`);
    console.error(`    ${shown(join(outDir, '__pledge__', 'attestation.json'))}: deploy it with the build, and check a deployed copy with \`pledge report verify <dir>\`.`);
    return 0;
  } catch (e) {
    console.error(`  ✖ ${(e as Error).message}`);
    return 1;
  }
}

async function verifyUrlCommand(options: ReportCommandOptions): Promise<number> {
  const { checkPublished } = await import('./attestation');
  const keys = [...(options.key ? [options.key] : []), ...(process.env.PLEDGE_BUILD_TRUSTED_KEYS ?? '').split(/[,\s]+/)].filter(Boolean);
  const result = await checkPublished(options.url!, { digest: options.digest, keys });
  if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else {
    const a = result.attestation;
    console.error(`  pledge report verify --url ${options.url}${a ? ` (${a.app}${a.version ? ` ${a.version}` : ''}${a.commit ? `, commit ${a.commit.sha.slice(0, 7)}` : ''})` : ''}`);
    for (const c of result.checks) console.error(`    ${c.ok ? '✓' : '✖'} ${c.text}`);
    console.error(result.ok ? '\n  The site serves the attested build (as far as it can be seen from outside).' : '\n  ✖ The site does not match its attestation.');
  }
  return result.ok ? 0 : 1;
}

function verifyCommand(config: PledgeConfig, options: ReportCommandOptions): number {
  const dir = options.target ? resolve(options.target) : outDirOf(config);
  const result = checkDeployed(dir, { digest: options.digest });
  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const a = result.attestation;
    console.error(`  pledge report verify: ${shown(dir)}${a ? ` (${a.app}${a.version ? ` ${a.version}` : ''}${a.commit ? `, commit ${a.commit.sha.slice(0, 7)}` : ''})` : ''}`);
    for (const c of result.checks) console.error(`    ${c.ok ? '✓' : '✖'} ${c.text}`);
    console.error(result.ok ? '\n  The deployed build is the attested one.' : '\n  ✖ The deployed build does not match its attestation.');
  }
  return result.ok ? 0 : 1;
}

/** The app's folder inside its git repository (`apps/shop/`), so SARIF paths match the repository. */
export function gitPrefix(config: PledgeConfig): string {
  try {
    const prefix = execFileSync('git', ['rev-parse', '--show-prefix'], { cwd: resolve(config.rootDir), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return prefix && !prefix.endsWith('/') ? `${prefix}/` : prefix;
  } catch {
    return '';
  }
}

/**
 * `pledge report build`: client JS per route, the files each route loads
 * and the size history, as `.pledge/report/build.{json,html}` (or `--json`
 * to stdout). Run after `pledge build`; exit 1 when a route is over its
 * budget under --check/--strict.
 */
async function buildReportCommand(config: PledgeConfig, options: ReportCommandOptions): Promise<number> {
  const { buildReportFromManifest, readBuildHistory, renderBuildReportHtml, BUILD_HISTORY_FILE } = await import('./build-report');
  const manifest = join(config.rootDir, config.outDir, '__pledge_ps_manifest.json');
  const report = await buildReportFromManifest(manifest, config.jsBudgets);
  if (!report) {
    console.error(`  ✗ No build manifest at ${shown(manifest)}: run \`pledge build\` first.`);
    return 2;
  }
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (options.json && !options.output) {
    process.stdout.write(json);
  } else {
    const stem = write(config, options.output, 'build.json', json).replace(/\.json$/i, '');
    const history = readBuildHistory(join(config.rootDir, BUILD_HISTORY_FILE));
    const html = shown(write(config, `${stem}.html`, '', renderBuildReportHtml(report, history)));
    console.log(`  ✓ Build report: ${report.routes.length} route(s), ${(report.totalJsBytes / 1000).toFixed(1)} kB client JS, ${history.length} build(s) of history → ${html}`);
    if (report.over.length) console.warn(`  ⚠ Over budget: ${report.over.join(', ')}`);
  }
  return report.over.length && (options.check || options.strict) ? 1 : 0;
}
