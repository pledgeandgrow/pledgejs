import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseExploitTable, evaluateRules, parseVitestJson, qualify, qualifyCommand, type ExploitRow } from './qualify';
// @ts-expect-error -- plain .mjs script without type declarations
import { parseExploitTable as parseWithCheckScript } from '../../../../scripts/check-exploit-table.mjs';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const securityMd = readFileSync(join(repoRoot, 'docs', 'security.md'), 'utf8');

const TABLE = `
| ID | Exploit class | Mechanism | Test that must fail | Status |
| --- | --- | --- | --- | --- |
| \`xss\` | XSS | SafeHtml | \`a/x.test.ts\`, \`typetests/t.typetest.ts\` | covered |
| \`sqli\` | SQL injection | sql | \`a/s.test.ts\` | partial (adapters only) |
| \`tenant\` | Tenant leak | scope | — | open |
`;

/** ROADMAP goal 50 — `pledge qualify`. */
describe('parseExploitTable', () => {
  it('parses ids, titles, tests and coverage', () => {
    expect(parseExploitTable(TABLE)).toEqual([
      { id: 'xss', title: 'XSS', mechanism: 'SafeHtml', tests: ['a/x.test.ts', 'typetests/t.typetest.ts'], coverage: 'covered' },
      { id: 'sqli', title: 'SQL injection', mechanism: 'sql', tests: ['a/s.test.ts'], coverage: 'partial' },
      { id: 'tenant', title: 'Tenant leak', mechanism: 'scope', tests: [], coverage: 'open' },
    ]);
  });

  it('rejects a missing table or an invalid status', () => {
    expect(() => parseExploitTable('# nothing')).toThrow(/not found/);
    expect(() => parseExploitTable(TABLE.replace('| open |', '| done |'))).toThrow(/invalid status/);
  });

  it('parses the real docs/security.md table the same way as scripts/check-exploit-table.mjs', () => {
    const rows = parseExploitTable(securityMd);
    expect(rows.map((r) => r.id)).toContain('xss');
    expect(rows.length).toBeGreaterThanOrEqual(10);
    const viaScript = (parseWithCheckScript(securityMd) as Array<{ id: string; tests: string[]; status: string }>)
      .map((r) => [r.id, r.tests, r.status]);
    expect(rows.map((r) => [r.id, r.tests, r.coverage])).toEqual(viaScript);
  });
});

describe('evaluateRules', () => {
  const rows: ExploitRow[] = parseExploitTable(TABLE);
  it('pass / fail / missing', () => {
    const exists = (p: string) => p !== 'a/s.test.ts';
    expect(evaluateRules(rows, { results: new Map(), exists }).map((r) => [r.id, r.status, r.test]))
      .toEqual([['xss', 'pass', 'a/x.test.ts'], ['sqli', 'missing', 'a/s.test.ts'], ['tenant', 'missing', '']]);
    const results = new Map([['a/x.test.ts', false]]);
    expect(evaluateRules(rows, { results, exists: () => true })[0].status).toBe('fail');
  });
});

describe('parseVitestJson', () => {
  it('maps absolute test paths to repo-relative pass/fail', () => {
    const json = JSON.stringify({ testResults: [
      { name: 'C:/repo/packages/a.test.ts', status: 'passed' },
      { name: 'C:\\repo\\packages\\b.test.ts', status: 'failed' },
    ] });
    expect([...parseVitestJson(json, 'C:\\repo')]).toEqual([['packages/a.test.ts', true], ['packages/b.test.ts', false]]);
  });
});

describe('qualify (existence mode)', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('emits { framework, version, generatedAt, rules } evidence', async () => {
    dir = mkdtempSync(join(tmpdir(), 'pledge-qualify-'));
    mkdirSync(join(dir, 'docs'));
    mkdirSync(join(dir, 'a'));
    writeFileSync(join(dir, 'docs', 'security.md'), TABLE);
    writeFileSync(join(dir, 'a', 'x.test.ts'), '');
    mkdirSync(join(dir, 'typetests'));
    writeFileSync(join(dir, 'typetests', 't.typetest.ts'), '');
    const ev = qualify({ dir });
    expect(ev.framework).toBe('pledgestack');
    expect(ev.mode).toBe('existence');
    expect(typeof ev.version).toBe('string');
    expect(Number.isNaN(Date.parse(ev.generatedAt))).toBe(false);
    expect(ev.rules.map((r) => [r.id, r.status])).toEqual([['xss', 'pass'], ['sqli', 'missing'], ['tenant', 'missing']]);

    // A missing test on a covered row fails the command; partial/open rows do not.
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await qualifyCommand({ dir });
    expect(process.exitCode).toBeUndefined();
    rmSync(join(dir, 'a', 'x.test.ts'));
    await qualifyCommand({ dir });
    expect(process.exitCode).toBe(1);
  });

  it('every covered rule in the real table has its tests present', () => {
    const ev = qualify({ dir: repoRoot, run: false });
    // In the framework repo qualify runs the tests; here we only check presence.
    const missing = ev.rules.filter((r) => r.coverage === 'covered' && r.status === 'missing');
    expect(missing).toEqual([]);
  });
});
