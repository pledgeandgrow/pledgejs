import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig, type PledgeConfig, type UserConfig } from 'pledgestack-shared';
import { CAPABILITY_LOCK_FILE, MANIFEST_FILE } from './capability-diff';
import { formatReportSummary, REPORT_SCHEMA, reportExitCode, SECTION_ORDER, type ComplianceReport } from './compliance-report';
import { complianceReportFor, reportCommand } from './report';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'pledge-report-'));
  dirs.push(root);
  for (const [path, text] of Object.entries({ 'package.json': JSON.stringify({ name: 'shop', version: '1.4.0' }), ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** A config as `pledge` loads it: defaults resolved, app code granted only the database. */
const config = (root: string, extra: Partial<UserConfig> = {}) =>
  ({ ...resolveConfig({ capabilities: { defaultApp: ['db'] }, ...extra } as UserConfig), rootDir: root }) as PledgeConfig;

async function report(root: string, extra: Partial<UserConfig> = {}): Promise<ComplianceReport> {
  const r = await complianceReportFor(config(root, extra));
  return { ...r, generatedAt: 'T', commit: null };
}

const codes = (r: ComplianceReport) => SECTION_ORDER.flatMap((id) => r.sections[id].findings.map((f) => `${id} ${f.level} ${f.code}`));

const SCHEMA = `import { defineSchema, f } from '@pledgestack/kit';
export const Customer = defineSchema('customers', {
  id: f.id(),
  email: f.email().pii().retain('2y').purpose('billing'),
  notes: f.text().pii(),
});
`;

const GOOD = {
  'app/lib/permissions.ts': `import { definePermissions } from '@pledgestack/kit';\nexport const permissions = definePermissions({ permissions: ['orders.read'], roles: { staff: ['orders.read'] } });\n`,
  'app/api/orders/route.ts': `import { permissions } from '../../lib/permissions';\nexport async function GET(req) { permissions.assert(await user(req), 'orders.read'); return Response.json([]); }\n`,
};

describe('pledge report (pledge-report/v1)', () => {
  it('a clean app passes every section it can check', async () => {
    const r = await report(app(GOOD), { siteUrl: 'https://shop.example' });
    expect(r.schema).toBe(REPORT_SCHEMA);
    expect(r).toMatchObject({ app: 'shop', version: '1.4.0', framework: { name: 'pledgestack' }, counts: { errors: 0, warnings: 0 } });
    expect(Object.keys(r.sections)).toEqual(SECTION_ORDER);
    expect(Object.fromEntries(SECTION_ORDER.map((id) => [id, r.sections[id].status]))).toEqual({
      access: 'pass',
      personalData: 'pass',
      dataFlows: 'pass',
      network: 'pass',
      dependencies: 'skipped',
      rules: 'skipped',
      exceptions: 'pass',
      runtime: 'pass',
      build: 'skipped',
    });
    expect(r.sections.access.summary).toBe('0 actions, 1 route method, 0 pages');
    expect(r.sections.runtime.data).toMatchObject({ csrf: 'on', rateLimit: 'on', csp: 'enforced', siteUrl: 'https://shop.example', optOuts: [] });
    expect(reportExitCode(r)).toBe(0);
    expect(reportExitCode(r, true)).toBe(0);
  });

  it('collects findings from every section, with errors failing the run', async () => {
    const root = app({
      ...GOOD,
      'app/lib/schema.ts': SCHEMA,
      'app/lib/log.ts': `import { Customer } from './schema';\nexport function trace(c) { console.log(c.email); }\n`,
      'app/page.tsx': `import { unsafeHtml } from 'pledgestack';\nexport default function Home() { return unsafeHtml('<b>hi</b>'); }\n`,
      'app/api/hook/route.ts': `export async function POST() { return new Response(); }\n`,
      [`.pledge/${MANIFEST_FILE}`]: JSON.stringify({ capabilities_report: { 'left-pad': ['net:evil.example'], 'app/page.tsx': [] } }),
      [CAPABILITY_LOCK_FILE]: JSON.stringify({ lockVersion: 1, packages: {} }),
    });
    const r = await report(root, { rateLimit: false });
    expect(codes(r)).toEqual([
      'access error ACCESS_UNGUARDED_WRITE',
      'access warning ACCESS_RATE_LIMIT_OFF',
      'access info ACCESS_PUBLIC',
      'personalData warning PRIVACY_NO_RETENTION',
      'personalData warning PRIVACY_NO_PURPOSE',
      'dataFlows warning FLOW_LOGS_UNPROTECTED',
      'dataFlows warning FLOW_LOGS_UNPROTECTED',
      'dependencies warning DEPS_NEW_WITH_CAPABILITIES',
      'exceptions error EXCEPTION_UNJUSTIFIED',
      'exceptions error EXCEPTION_UNJUSTIFIED',
      'runtime info RUNTIME_NO_SITE_URL',
    ]);
    expect(r.counts).toEqual({ errors: 3, warnings: 6, info: 2 });
    expect(r.sections.dependencies.findings[0].message).toBe(`package left-pad is new and uses net:evil.example (not in ${CAPABILITY_LOCK_FILE})`);
    expect(r.sections.dataFlows.findings[0]).toMatchObject({ file: 'app/lib/log.ts', line: 2 });
    expect(r.sections.runtime.verdict).toBe('weakened: rateLimit (see Exceptions)');
    expect(r.sections.build).toMatchObject({ status: 'skipped', data: { built: true } });
    expect(reportExitCode(r)).toBe(1);

    const summary = formatReportSummary(r).join('\n');
    expect(summary).toContain('  PledgeStack compliance report: shop 1.4.0');
    expect(summary).toMatch(/Access control +0 actions, 2 route methods, 1 page +✖ 1 write without a guard/);
    expect(summary).toMatch(/Dependencies +1 package or module +⚠ 1 capability change since the lock/);
    expect(summary).toContain('✖ EXCEPTION_UNJUSTIFIED: unsafeHtml() trusts raw markup without a // SAFETY: <reason> comment (app/page.tsx:2)');
    expect(summary).not.toContain('ACCESS_PUBLIC'); // info stays in the JSON
    expect(summary).toContain('3 errors, 6 warnings.');
  });

  it('warns when there is a build but no capability lock', async () => {
    const r = await report(app({ ...GOOD, [`.pledge/${MANIFEST_FILE}`]: JSON.stringify({ capabilities_report: { react: [] } }) }));
    expect(codes(r)).toContain('dependencies warning DEPS_NO_LOCK');
    expect(reportExitCode(r)).toBe(0);
    expect(reportExitCode(r, true)).toBe(1);
  });

  it('checks the exploit-class rules in the framework repository', async () => {
    const root = app({
      'package.json': JSON.stringify({ name: 'pledgestack-monorepo' }),
      'packages/server/.keep': '',
      'packages/cli/package.json': JSON.stringify({ name: 'pledgestack', version: '9.9.9' }),
      'a/x.test.ts': '',
      'docs/security.md': [
        '| ID | Exploit class | Mechanism | Test that must fail | Status |',
        '| --- | --- | --- | --- | --- |',
        '| `xss` | XSS | SafeHtml | `a/x.test.ts` | covered |',
        '| `sqli` | SQL injection | sql | `a/missing.test.ts` | covered |',
        '',
      ].join('\n'),
    });
    const r = await report(root);
    expect(r.framework.version).toBe('9.9.9');
    expect(r.sections.rules).toMatchObject({ status: 'fail', summary: '2 rules' });
    expect(r.sections.rules.findings).toEqual([{ section: 'rules', level: 'error', code: 'RULE_TEST_MISSING', message: 'sqli SQL injection: test a/missing.test.ts is missing', file: 'a/missing.test.ts' }]);
  });

  it('pledge report writes report.json and returns the exit code', async () => {
    const root = app({ ...GOOD, 'app/lib/schema.ts': SCHEMA });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await reportCommand(undefined, config(root))).toBe(0);
    const written = JSON.parse(readFileSync(join(root, '.pledge', 'report', 'report.json'), 'utf8')) as ComplianceReport;
    expect(written.schema).toBe(REPORT_SCHEMA);
    expect(written.counts.warnings).toBe(2);
    expect(await reportCommand(undefined, config(root), { strict: true })).toBe(1);
    // Markdown goes to stdout; the exit code still follows the findings.
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    expect(await reportCommand(undefined, config(root), { markdown: true })).toBe(0);
    expect(err.mock.calls.flat().join('\n')).toContain('Report: ');
  });
});
