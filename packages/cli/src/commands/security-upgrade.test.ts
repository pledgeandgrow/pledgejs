import { describe, it, expect, vi, afterEach } from 'vitest';
import { compareSemver, findSecurityFixes, fixedVersionFor, releaseWaitMinutes, updateReleaseWaitExceptions, type SecurityFix } from './security-upgrade';

afterEach(() => vi.restoreAllMocks());

const NOW = new Date('2026-12-16T12:00:00Z');
const vuln = (id: string, name: string, ranges: Array<Array<{ introduced?: string; fixed?: string }>>, aliases: string[] = []) => ({
  id, aliases, affected: [{ package: { ecosystem: 'npm', name }, ranges: ranges.map((events) => ({ type: 'SEMVER', events })) }],
});

function stubFetch(vulns: Record<string, ReturnType<typeof vuln>>, byPackage: Record<string, string[]>, times: Record<string, Record<string, string>>) {
  const calls: string[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (url.endsWith('/querybatch')) {
      const { queries } = JSON.parse(String(init?.body)) as { queries: Array<{ package: { name: string }; version: string }> };
      return Response.json({ results: queries.map((q) => ({ vulns: (byPackage[`${q.package.name}@${q.version}`] ?? []).map((id) => ({ id })) })) });
    }
    const v = /\/vulns\/(.+)$/.exec(url);
    if (v) return Response.json(vulns[v[1]]);
    const name = decodeURIComponent(url.split('registry.npmjs.org/')[1]);
    return Response.json({ time: times[name] ?? {} });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('pledge upgrade --security', () => {
  it('finds the fixing release for the installed version', () => {
    const v = vuln('GHSA-aaaa-bbbb-cccc', 'lib', [[{ introduced: '0' }, { fixed: '1.2.4' }, { introduced: '2.0.0' }, { fixed: '2.3.1' }]]);
    expect(fixedVersionFor(v, 'lib', '1.2.3')).toBe('1.2.4');
    expect(fixedVersionFor(v, 'lib', '2.1.0')).toBe('2.3.1');
    expect(fixedVersionFor(v, 'lib', '1.5.0')).toBeNull();
    expect(fixedVersionFor(v, 'other', '1.2.3')).toBeNull();
    expect(compareSemver('1.2.3-beta.1', '1.2.3')).toBeLessThan(0);
    expect(compareSemver('1.10.0', '1.9.9')).toBeGreaterThan(0);
  });

  it('marks a fix younger than the wait as held, an older one as not', async () => {
    const { f } = stubFetch(
      { 'OSV-1': vuln('OSV-1', 'fresh', [[{ introduced: '0' }, { fixed: '1.0.1' }]], ['GHSA-fres-hfix-0001']), 'OSV-2': vuln('OSV-2', 'old', [[{ introduced: '0' }, { fixed: '3.0.0' }]]) },
      { 'fresh@1.0.0': ['OSV-1'], 'old@2.0.0': ['OSV-2'] },
      { fresh: { '1.0.1': '2026-12-16T08:00:00Z' }, old: { '3.0.0': '2026-11-01T00:00:00Z' } },
    );
    const fixes = await findSecurityFixes([{ name: 'fresh', version: '1.0.0' }, { name: 'old', version: '2.0.0' }, { name: 'clean', version: '1.0.0' }], { fetchImpl: f, waitMinutes: 1440, now: NOW });
    expect(fixes).toEqual([
      { name: 'fresh', installed: '1.0.0', fixed: '1.0.1', advisories: ['GHSA-fres-hfix-0001'], publishedAt: '2026-12-16T08:00:00Z', heldByWait: true },
      { name: 'old', installed: '2.0.0', fixed: '3.0.0', advisories: ['OSV-2'], publishedAt: '2026-11-01T00:00:00Z', heldByWait: false },
    ]);
  });

  it('drops names and versions that are not plain npm names and semver (they reach a shell)', async () => {
    const { f } = stubFetch(
      { 'OSV-3': vuln('OSV-3', 'evil & calc', [[{ introduced: '0' }, { fixed: '1.0.1' }]]), 'OSV-4': vuln('OSV-4', 'lib', [[{ introduced: '0' }, { fixed: '1.0.1 && calc' }]]) },
      { 'evil & calc@1.0.0': ['OSV-3'], 'lib@1.0.0': ['OSV-4'] },
      {},
    );
    expect(await findSecurityFixes([{ name: 'evil & calc', version: '1.0.0' }, { name: 'lib', version: '1.0.0' }], { fetchImpl: f, now: NOW })).toEqual([]);
  });

  it('adds dated exceptions to the wait, keeps other entries, and lets expired ones lapse', () => {
    const yaml = "allowBuilds:\n  esbuild: true\nminimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - pledgestack\n  - 'old-fix' # pledge upgrade --security: GHSA-x fixed in 1.0.0, until 2026-12-15T00:00:00Z\n";
    expect(releaseWaitMinutes(yaml)).toBe(1440);
    const fixes: SecurityFix[] = [{ name: 'fresh', installed: '1.0.0', fixed: '1.0.1', advisories: ['GHSA-fres-hfix-0001'], heldByWait: true }, { name: 'old', installed: '2.0.0', fixed: '3.0.0', advisories: ['OSV-2'], heldByWait: false }];
    const r = updateReleaseWaitExceptions(yaml, fixes, 1440, NOW);
    expect(r.added).toEqual(['fresh']);
    expect(r.expired).toEqual(['old-fix']);
    expect(r.yaml).toBe("allowBuilds:\n  esbuild: true\nminimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - pledgestack\n  - 'fresh' # pledge upgrade --security: GHSA-fres-hfix-0001 fixed in 1.0.1, until 2026-12-17T12:00:00Z\n");
    // Run again a day later: the exception lapses on its own.
    expect(updateReleaseWaitExceptions(r.yaml, [], 1440, new Date('2026-12-18T00:00:00Z')).expired).toEqual(['fresh']);
  });
});
