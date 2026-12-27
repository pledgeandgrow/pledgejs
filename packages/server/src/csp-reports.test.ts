import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { createRequestHandler } from './handler';
import { CspReportCollector, cspReportFile, formatCspReportSummary, parseCspReports, readCspReportSummary } from './csp-reports';

/** ROADMAP-2 goal 144 — CSP and Trusted Types reporting. */
const legacy = {
  'csp-report': {
    'document-uri': 'https://shop.example/orders?token=secret123',
    'violated-directive': 'script-src-elem',
    'effective-directive': 'script-src-elem',
    'blocked-uri': 'https://evil.example/x.js?session=abc',
    'source-file': 'https://shop.example/__pledge__/client.js',
    'line-number': 12,
    disposition: 'enforce',
  },
};
const reportingApi = [
  {
    type: 'csp-violation',
    url: 'https://shop.example/admin',
    body: { documentURL: 'https://shop.example/admin', effectiveDirective: 'require-trusted-types-for', blockedURL: 'trusted-types-sink', disposition: 'report' },
  },
];

describe('parseCspReports', () => {
  it('normalizes both formats and strips query strings', () => {
    const [v] = parseCspReports(JSON.stringify(legacy));
    expect(v).toEqual({
      directive: 'script-src-elem', blocked: 'https://evil.example/x.js', page: '/orders',
      sourceFile: 'https://shop.example/__pledge__/client.js', line: 12, trustedTypes: false, disposition: 'enforce',
    });
    const [tt] = parseCspReports(JSON.stringify(reportingApi));
    expect(tt).toMatchObject({ directive: 'require-trusted-types-for', trustedTypes: true, page: '/admin', disposition: 'report' });
    expect(JSON.stringify(parseCspReports(JSON.stringify(legacy)))).not.toMatch(/secret123|session=abc/);
  });

  it('discards garbage', () => {
    expect(parseCspReports('not json')).toEqual([]);
    expect(parseCspReports('{"foo":1}')).toEqual([]);
    expect(parseCspReports('[1,null,"x"]')).toEqual([]);
  });

  it('aggregates and bounds groups', () => {
    const c = new CspReportCollector();
    const v = parseCspReports(JSON.stringify(legacy));
    c.record(v);
    c.record(v);
    expect(c.summary().groups).toHaveLength(1);
    expect(c.summary().groups[0].count).toBe(2);
    for (let i = 0; i < 250; i++) c.record([{ ...v[0], page: `/p${i}` }]);
    expect(c.summary().groups.length).toBe(200);
    expect(c.summary().dropped).toBe(51);
    expect(c.summary().total).toBe(252);
  });
});

describe('/__pledge__/csp-report endpoint', () => {
  let root: string;
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('a seeded violation shows up in the summary that pledge doctor reads', async () => {
    root = mkdtempSync(join(tmpdir(), 'pledge-csp-'));
    mkdirSync(join(root, 'app'), { recursive: true });
    writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
    const config = { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', rsc: false } as unknown as PledgeConfig;
    const { handler } = createRequestHandler({ config, isDev: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const body of [legacy, reportingApi]) {
        const res = await handler({
          url: new URL('http://localhost/__pledge__/csp-report'),
          method: 'POST',
          headers: { host: 'localhost', 'content-type': Array.isArray(body) ? 'application/reports+json' : 'application/csp-report' },
          body: JSON.stringify(body),
          remoteAddress: '203.0.113.9',
        });
        expect(res.status).toBe(204);
      }
    } finally {
      warn.mockRestore();
    }
    const file = cspReportFile(root, '.pledge');
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf-8')).not.toContain('secret123');
    const summary = readCspReportSummary(file)!;
    expect(summary.total).toBe(2);
    const lines = formatCspReportSummary(summary);
    expect(lines.some((l) => l.startsWith('CSP script-src-elem blocked https://evil.example/x.js on /orders'))).toBe(true);
    expect(lines.some((l) => l.startsWith('Trusted Types require-trusted-types-for') && l.endsWith('[report-only]'))).toBe(true);

  });

  it('reports do not spend the visitor\'s own request budget', async () => {
    root = mkdtempSync(join(tmpdir(), 'pledge-csp-rl-'));
    mkdirSync(join(root, 'app'), { recursive: true });
    writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
    const config = { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', rsc: false, rateLimit: { maxTokens: 5, refillRate: 0.001 } } as unknown as PledgeConfig;
    const { handler } = createRequestHandler({ config, isDev: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const remoteAddress = '203.0.113.77';
    const visit = () => handler({ url: new URL('http://localhost/'), method: 'GET', headers: { host: 'localhost' }, body: null, remoteAddress });
    try {
      // The visit opens the client's bucket at the configured 5 tokens; on a
      // shared key the reports would drain it (or, sent first, open it at 60).
      expect((await visit()).status).not.toBe(429);
      for (let i = 0; i < 10; i++) {
        await handler({
          url: new URL('http://localhost/__pledge__/csp-report'),
          method: 'POST',
          headers: { host: 'localhost', 'content-type': 'application/csp-report' },
          body: JSON.stringify(legacy),
          remoteAddress,
        });
      }
      expect((await visit()).status).not.toBe(429);
    } finally {
      warn.mockRestore();
    }

  });
});
