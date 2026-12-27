import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig, type PledgeConfig, type UserConfig } from 'pledgestack-shared';
import type { ComplianceReport } from './compliance-report';
import { escapeHtml, renderReportHtml, renderReportMarkdown, reportDigest } from './compliance-report-render';
import { complianceReportFor, reportCommand } from './report';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'pledge-render-'));
  dirs.push(root);
  for (const [path, text] of Object.entries({ 'package.json': JSON.stringify({ name: 'shop', version: '2.0.0' }), ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const config = (root: string, extra: Partial<UserConfig> = {}) =>
  ({ ...resolveConfig({ capabilities: { defaultApp: ['db'] }, ...extra } as UserConfig), rootDir: root }) as PledgeConfig;

const HOSTILE = '<img src=x onerror=alert(1)> "quoted" | piped `tick`';

/** An app whose own text tries to break out of the page and the tables. */
const FILES = {
  'app/lib/schema.ts': `import { defineSchema, f } from '@pledgestack/kit';\nexport const Customer = defineSchema('customers', { id: f.id(), email: f.email().pii() });\n`,
  'app/api/hook/route.ts': `// PUBLIC: ${HOSTILE}\nexport async function POST() { return new Response(); }\n`,
  'app/api/open/route.ts': `export async function DELETE() { return new Response(); }\n`,
  'app/page.tsx': `import { unsafeHtml } from 'pledgestack';\nexport default function Home() { return unsafeHtml('<b>x</b>'); }\n`,
};

async function fixture(): Promise<{ report: ComplianceReport; json: string; digest: string }> {
  const report = { ...(await complianceReportFor(config(app(FILES)))), generatedAt: '2026-12-16T00:00:00.000Z', commit: { sha: 'abc1234def5678', dirty: true } };
  const json = `${JSON.stringify(report, null, 2)}\n`;
  return { report, json, digest: reportDigest(json) };
}

describe('report rendering', () => {
  it('the digest is the SHA-256 of the JSON as written', () => {
    expect(reportDigest('{}\n')).toBe(`sha256:${createHash('sha256').update('{}\n').digest('hex')}`);
  });

  it('HTML: self-contained, escaped, with a CSP that pins its stylesheet', async () => {
    const { report, digest } = await fixture();
    const html = renderReportHtml(report, digest);

    // Nothing loads from anywhere: no scripts, no external resources, only in-page links.
    expect(html).not.toMatch(/<(?:script|link|img|iframe|object|embed|form)\b|\ssrc="|@import|url\(/i);
    for (const [, href] of html.matchAll(/href="([^"]*)"/g)) expect(href.startsWith('#')).toBe(true);

    // The app's hostile text is inert.
    expect(html).toContain(escapeHtml('<img src=x onerror=alert(1)> "quoted" | piped'));
    expect(html).not.toContain('<img src=x');

    // The stylesheet's hash is the one the CSP allows, and nothing else is allowed.
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1];
    const hash = createHash('sha256').update(style).digest('base64');
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;sha256-${hash}&#39;; img-src &#39;none&#39;; form-action &#39;none&#39;; base-uri &#39;none&#39;">`);

    expect(html).toContain('<title>Compliance report: shop 2.0.0</title>');
    expect(html).toContain('Commit <code>abc1234def56 (with uncommitted changes)</code>');
    expect(html).toContain(`<p><code>${digest}</code></p>`);
    // Findings first, errors before warnings; each links to its section.
    const findings = html.slice(html.indexOf('id="findings"'), html.indexOf('<section'));
    expect(findings.indexOf('ACCESS_UNGUARDED_WRITE')).toBeLessThan(findings.indexOf('PRIVACY_NO_RETENTION'));
    expect(findings).toContain('<a href="#section-access">Access control</a>');
    for (const id of ['access', 'personal-data', 'data-flows', 'network', 'dependencies', 'rules', 'exceptions', 'runtime', 'build']) {
      expect(html).toContain(`<section id="section-${id}">`);
    }
    // Backticked text in verdicts becomes code; the access table shows the intent.
    expect(html).toContain('run <code>pledge build</code> to record capabilities');
    expect(html).toContain('<td><code>POST /api/hook</code></td><td>route</td><td>—</td><td>public (on purpose)</td>');
  });

  it('Markdown: the same facts, with table cells that cannot break the table', async () => {
    const { report, digest } = await fixture();
    const md = renderReportMarkdown(report, digest);
    expect(md).toMatch(/^# Compliance report: shop 2\.0\.0\n/);
    expect(md).toContain(`report \`${digest}\``);
    expect(md).toContain('**2 errors, 2 warnings.**');
    expect(md).toContain('| [Access control](#section-access) | ✖ fail | 0 actions, 2 route methods, 1 page | 1 write without a guard |');
    expect(md).toContain('| error | Exceptions | `EXCEPTION_UNJUSTIFIED` | unsafeHtml() trusts raw markup without a // SAFETY: \\<reason\\> comment | `app/page.tsx:2` |');
    // The hostile reason: no raw HTML, pipes escaped, so every table row keeps its column count.
    expect(md).not.toMatch(/(?<!\\)<img/);
    expect(md).toContain('\\<img src=x onerror=alert(1)\\> "quoted" \\| piped `tick`');
    // Every row has as many cells as its table's header.
    const cols = (l: string) => l.replace(/\\\|/g, '').replace(/`[^`]*`/g, 'c').split('|').length;
    const lines = md.split('\n');
    let header: string | null = null;
    let rows = 0;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i + 1]?.startsWith('|---')) header = lines[i];
      else if (!lines[i].startsWith('|')) header = null;
      else if (header && !lines[i].startsWith('|---')) {
        expect(cols(lines[i]), lines[i]).toBe(cols(header));
        rows++;
      }
    }
    expect(rows).toBeGreaterThan(20);
  });

  it('pledge report writes report.json, report.md and report.html side by side', async () => {
    const root = app(FILES);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await reportCommand(undefined, config(root))).toBe(1);
    const dir = join(root, '.pledge', 'report');
    const json = readFileSync(join(dir, 'report.json'), 'utf8');
    expect(readFileSync(join(dir, 'report.html'), 'utf8')).toContain(reportDigest(json));
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toContain(reportDigest(json));

    const out = join(root, 'audit', 'q4.json');
    await reportCommand(undefined, config(root), { output: out });
    expect(['q4.json', 'q4.md', 'q4.html'].map((f) => existsSync(join(root, 'audit', f)))).toEqual([true, true, true]);

    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await reportCommand(undefined, config(root), { markdown: true });
    expect(String(stdout.mock.calls[0][0])).toMatch(/^# Compliance report: shop/);
  });
});
