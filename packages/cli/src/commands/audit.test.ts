import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { listSecurityOptOuts } from 'pledgestack-shared';
import { findEscapeHatches, runAudit, auditConfigOptOuts, auditCommand, ESCAPE_HATCH_PATTERNS } from './audit';
import { ESCAPE_HATCH_PATTERNS as ESLINT_PATTERNS } from '../../../eslint-plugin-pledge/src/escape-hatches';

/** ROADMAP goal 49 — `pledge audit`. */
describe('findEscapeHatches', () => {
  it('finds every escape-hatch kind', () => {
    const src = [
      'const a = <div dangerouslySetInnerHTML={{ __html: x }} />;',
      "const b = unsafeHtml(m, 'why');",
      "const c = unsafeSql(raw, 'why');",
      "await db.query('SELECT * FROM t WHERE id = ' + id);",
      'await prisma.$queryRawUnsafe(q);',
      "const u = unsafeUrl(x, 'why');",
      'el.innerHTML = x;',
      "const csp = \"default-src 'self'; script-src 'unsafe-eval'\";",
      'export const csrf = false;',
      "export const capabilities = ['db', 'net:api.example.com'];",
    ].join('\n');
    const kinds = findEscapeHatches(src).map((h) => h.kind);
    expect(kinds).toEqual([
      'dangerously-set-inner-html', 'unsafe-html', 'unsafe-sql', 'raw-sql', 'raw-sql',
      'unsafe-typed-value', 'dom-html-sink', 'relaxed-csp', 'csrf-off', 'capabilities',
    ]);
    expect(findEscapeHatches(src).at(-1)?.description).toBe('granted capabilities: db, net:api.example.com');
    expect(findEscapeHatches(src).every((h) => h.justification === null)).toBe(true);
  });

  it('reads SAFETY justifications from the same or previous line only', () => {
    const src = "// SAFETY: static legal copy\nconst a = unsafeHtml(m, 'x');\nconst b = unsafeHtml(m, 'x'); // SAFETY: also static\n\nconst c = unsafeHtml(m, 'x');";
    expect(findEscapeHatches(src).map((h) => h.justification)).toEqual(['static legal copy', 'also static', null]);
  });

  it('ignores the typed alternatives, reads and comments', () => {
    const src = 'const q = sql`select 1`;\nconst h = html`<p>${x}</p>`;\nconst s = el.innerHTML;\nif (el.innerHTML === "") {}\n// unsafeHtml( in prose\nrouter.get("/select");';
    expect(findEscapeHatches(src)).toEqual([]);
  });

  it('a route without the CSRF check, however it is written (goal 522)', () => {
    const hit = (src: string) => findEscapeHatches(src).map((h) => [h.kind, h.justification]);
    expect(hit('// SAFETY: the bank posts back, signed\nexport const csrf = false;')).toEqual([['csrf-off', 'the bank posts back, signed']]);
    for (const src of ['export let csrf: false = false', 'const csrf = false;\nexport { POST, csrf };']) expect(hit(src)).toEqual([['csrf-off', null]]);
    for (const src of ['export const csrf = createCsrf();', 'const csrf = false;', "import { csrfToken } from 'x';"]) expect(hit(src)).toEqual([]);
  });

  it('matches the ESLint rule pattern list exactly', () => {
    const norm = (ps: ReadonlyArray<{ kind: string; re: RegExp; description: string }>) =>
      ps.map((p) => [p.kind, p.re.source, p.re.flags, p.description]);
    expect(norm(ESCAPE_HATCH_PATTERNS)).toEqual(norm(ESLINT_PATTERNS));
  });
});

describe('runAudit / auditCommand', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  function app(files: Record<string, string>): string {
    dir = mkdtempSync(join(tmpdir(), 'pledge-audit-'));
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(join(dir, rel, '..'), { recursive: true });
      writeFileSync(join(dir, rel), body);
    }
    return dir;
  }

  it('scans app/, lib/, src/, components/ and skips tests and node_modules', () => {
    const root = app({
      'app/page.tsx': "// SAFETY: marketing copy from CMS export, sanitized at build\nexport default () => <div dangerouslySetInnerHTML={{ __html: c }} />;",
      'lib/db.ts': "export const q = (id: string) => db.query(`select * from t where id = ${id}`);",
      'components/x.tsx': 'el.innerHTML = s;',
      'src/a.test.ts': "unsafeHtml('x', 'y');",
      'app/node_modules/pkg/index.js': "unsafeHtml('x', 'y');",
      'scripts/other.ts': "unsafeHtml('x', 'y');",
    });
    const r = runAudit(root);
    expect(r.findings.map((f) => `${f.file}:${f.kind}:${f.justified}`).sort()).toEqual([
      'app/page.tsx:dangerously-set-inner-html:true',
      'components/x.tsx:dom-html-sink:false',
      'lib/db.ts:raw-sql:false',
    ]);
    expect(r.unjustified).toBe(2);
  });

  it('reports config opt-outs, justified by a SAFETY comment next to the key', () => {
    const optOuts = listSecurityOptOuts({ csrf: false, cspReportOnly: true });
    const source = "export default {\n  // SAFETY: API-only service, token auth, no cookies\n  csrf: false,\n  cspReportOnly: true,\n};";
    const f = auditConfigOptOuts(optOuts, source, 'pledge.config.ts');
    expect(f.map((x) => [x.line, x.justified])).toEqual([[3, true], [4, false]]);
  });

  it('auditCommand --json prints the report and sets exit code 1 on unjustified findings', async () => {
    const root = app({ 'app/page.tsx': "const h = unsafeHtml(m, 'x');" });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const report = await auditCommand({ dir: root, json: true });
    expect(JSON.parse(log.mock.calls[0][0] as string).unjustified).toBe(1);
    expect(report.findings[0].kind).toBe('unsafe-html');
    expect(process.exitCode).toBe(1);
  });

  it('exits 0 when every escape hatch is justified', async () => {
    const root = app({ 'app/page.tsx': "const h = unsafeHtml(m, 'x'); // SAFETY: static footer markup" });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const report = await auditCommand({ dir: root });
    expect(report.unjustified).toBe(0);
    expect(process.exitCode).toBeUndefined();
  });
});
