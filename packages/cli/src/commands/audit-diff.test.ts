/**
 * ROADMAP-2 goal 151: `pledge audit --diff <ref>` reports only what a change
 * adds — new unsafe sinks, capabilities, relaxed CSP and security opt-outs —
 * as a pull-request comment. Runs on the fixture PR of
 * scripts/audit-diff-fixture.mjs (the CI job `audit-diff` runs that script
 * against the built CLI).
 */
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditCommand, diffAudits, formatAuditDiffMarkdown, type AuditDiff, type AuditReport } from './audit';
// @ts-expect-error -- plain .mjs script without types
import { createFixtureRepo, EXPECTED } from '../../../../scripts/audit-diff-fixture.mjs';

// One fixture repository for the file (git + config loading are the slow part).
let repo = '';
beforeAll(() => {
  repo = createFixtureRepo(mkdtempSync(join(tmpdir(), 'pledge-audit-diff-test-'))) as string;
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));
afterEach(() => {
  process.exitCode = 0;
});
const fixture = () => repo;

describe('pledge audit --diff (goal 151)', () => {
  it('lists exactly the fixture PR\'s new findings in a PR comment and fails on the unjustified ones', async () => {
    const dir = fixture();
    const diff = (await auditCommand({ dir, diff: 'main', markdown: true })) as AuditDiff;
    expect(diff.added.map((f) => f.description).sort()).toEqual([...(EXPECTED.added as string[])].sort());
    expect(diff.removed.map((f) => f.description)).toEqual(EXPECTED.removed);
    expect(diff.unjustifiedAdded).toBe(EXPECTED.unjustifiedAdded);
    expect(process.exitCode).toBe(1);
    // The base snapshot is cleaned up.
    expect(readdirSync(join(dir, '.pledge')).filter((n) => n.startsWith('audit-base'))).toEqual([]);

    const md = formatAuditDiffMarkdown(diff);
    expect(md).toContain('<!-- pledge-audit-diff -->');
    expect(md).toContain('| ✗ | Unsafe sink | `app/page.tsx:5` | unsafeHtml() trusts raw markup | **missing** |');
    expect(md).toContain('| ✗ | Capability | `app/api/items/route.ts:1` | granted capabilities: db, net:api.example.com |');
    expect(md).toContain('| ✓ | Relaxed CSP | `app/embed/page.tsx:2` |');
    expect(md).toContain('Security opt-out');
    // The justified hatch that was already on main is not repeated.
    expect(md).not.toContain('static banner markup');
  });

  it('an unchanged tree reports nothing new and passes', async () => {
    const dir = fixture();
    const diff = (await auditCommand({ dir, diff: 'pr', json: true })) as AuditDiff;
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(formatAuditDiffMarkdown(diff)).toContain('No new unsafe sinks, capabilities, relaxed CSP or security opt-outs.');
  });

  it('refuses refs that are not git refs, and unknown refs', async () => {
    const dir = fixture();
    await expect(auditCommand({ dir, diff: '--output=/tmp/x' })).rejects.toThrow(/not a git ref/);
    await expect(auditCommand({ dir, diff: 'no-such-branch' })).rejects.toThrow(/unknown git ref/);
  });

  it('diffAudits ignores moved lines but counts duplicates', () => {
    const f = (line: number) => ({ kind: 'unsafe-html' as const, description: 'unsafeHtml() trusts raw markup', line, column: 1, snippet: 'unsafeHtml(x)', justification: null, file: 'app/a.tsx', justified: false });
    const report = (findings: ReturnType<typeof f>[]): AuditReport => ({ rootDir: '.', findings, unjustified: findings.length });
    expect(diffAudits(report([f(1)]), report([f(9)])).added).toEqual([]);
    expect(diffAudits(report([f(1)]), report([f(1), f(2)])).added).toHaveLength(1);
    expect(diffAudits(report([f(1), f(2)]), report([f(1)])).removed).toHaveLength(1);
  });
});
