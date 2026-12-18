import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jsBudgetReport } from 'pledgestack-bundler-pledgepack';
import { buildReport, recordBuildHistory, readBuildHistory, renderBuildReportHtml, BUILD_HISTORY_MAX } from './build-report';

const routes = (home: number, blog: number) => [
  { path: '/', file: 'app/page.tsx', js_bytes: home, client_assets: [{ file: '__pledge__/entry-0.js', kind: 'js', bytes: home - 100 }, { file: '__pledge__/app.css', kind: 'css', bytes: 100 }] },
  { path: '/blog/:slug', file: 'app/blog/[slug]/page.tsx', js_bytes: blog, client_assets: [] },
  { path: '/api/items', file: 'app/api/items/route.ts', js_bytes: 999, client_assets: [] },
];
const report = (home: number, blog: number) => buildReport(jsBudgetReport(routes(home, blog), { default: 10_000 }), routes(home, blog));

describe('build report', () => {
  it('joins budgets with the files each route loads, largest first, API routes left out', () => {
    const r = report(9_000, 0);
    expect(r.routes.map((x) => x.path)).toEqual(['/', '/blog/:slug']);
    expect(r.routes[0]).toMatchObject({ jsBytes: 9_000, budget: 10_000, status: 'warn' });
    expect(r.routes[0].assets.map((a) => a.file)).toEqual(['__pledge__/entry-0.js', '__pledge__/app.css']);
    expect(r.routes[1].assets).toEqual([]);
  });

  it('records history only when sizes change, and caps it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-history-'));
    const file = join(dir, '.pledge-cache', 'build-history.json');
    try {
      expect(recordBuildHistory(file, report(5_000, 0), { at: new Date(0), commit: 'abc1234' })).toBe(true);
      // A rebuild with the same sizes (pledge verify) adds nothing.
      expect(recordBuildHistory(file, report(5_000, 0))).toBe(false);
      expect(recordBuildHistory(file, report(6_000, 0))).toBe(true);
      const h = readBuildHistory(file);
      expect(h).toHaveLength(2);
      expect(h[0]).toEqual({ at: '1970-01-01T00:00:00.000Z', commit: 'abc1234', totalJsBytes: 5_000, routes: { '/': 5_000, '/blog/:slug': 0 } });
      for (let i = 0; i < BUILD_HISTORY_MAX + 5; i++) recordBuildHistory(file, report(7_000 + i, 0));
      expect(readBuildHistory(file)).toHaveLength(BUILD_HISTORY_MAX);
      // A corrupt file starts over instead of failing the build.
      writeFileSync(file, '{not json');
      expect(readBuildHistory(file)).toEqual([]);
      expect(recordBuildHistory(file, report(1, 0))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('renders one static page: no script, escaped names, deltas and trend', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-history-'));
    const file = join(dir, 'h.json');
    try {
      recordBuildHistory(file, report(5_000, 0));
      const now = report(12_000, 0);
      now.routes[1].path = '/<script>';
      recordBuildHistory(file, now);
      const html = renderBuildReportHtml(now, readBuildHistory(file));
      expect(html).not.toMatch(/<script/i);
      expect(html).toContain('&lt;script&gt;');
      expect(html).toContain('1 over budget');
      expect(html).toContain('+7.0 kB');
      expect(html).toContain('<polyline');
      expect(html).toContain('__pledge__/entry-0.js');
      expect(readFileSync(file, 'utf8')).toContain('pledge-build-history/v1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
