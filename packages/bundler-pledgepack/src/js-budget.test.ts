import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { budgetFor, formatJsBudgetReport, jsBudgetReport, jsBudgetReportFromManifest } from './js-budget';
import { createBuildPolicy, DEFAULT_JS_BUDGET } from './policy';

const asset = (file: string, bytes: number, kind = 'js') => ({ file, bytes, kind, integrity: 'sha384-AAAA' });
const routes = [
  { path: '/', js_bytes: 20_000, client_assets: [asset('runtime.js', 15_000), asset('home.css', 2_000, 'css')] },
  { path: '/admin/orders', js_bytes: 140_000, client_assets: [asset('runtime.js', 15_000), asset('datatable-island.js', 125_000)] },
  { path: '/admin/reports', js_bytes: 260_000, client_assets: [asset('runtime.js', 15_000), asset('charts.js', 245_000)] },
  { path: '/admin/settings', js_bytes: 90_000, client_assets: [] },
];

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe('per-page JS budget report (ROADMAP goal 79)', () => {
  it('resolves budgets: exact route, then longest /* prefix, then default (DEFAULT_JS_BUDGET)', () => {
    const budgets = { default: 100_000, routes: { '/admin/*': 150_000, '/admin/reports': 300_000 } };
    expect(budgetFor('/admin/reports', budgets)).toBe(300_000);
    expect(budgetFor('/admin/orders', budgets)).toBe(150_000);
    expect(budgetFor('/', budgets)).toBe(100_000);
    expect(budgetFor('/administrator', budgets)).toBe(100_000);
    expect(budgetFor('/')).toBe(DEFAULT_JS_BUDGET);
  });

  it('measures js_bytes per route against the policy budget and flags overruns', () => {
    // Same budgets the build policy hands to pledgepack.
    const policy = createBuildPolicy({ rootDir: '/x', appDir: 'app', jsBudgets: { routes: { '/admin/settings': 80_000 } } }, { routeCapabilities: {} });
    const report = jsBudgetReport(routes, policy.js_budgets);
    expect(report.routes.map((r) => [r.path, r.status])).toEqual([
      ['/admin/reports', 'over'],
      ['/admin/settings', 'over'],
      ['/admin/orders', 'warn'],
      ['/', 'ok'],
    ]);
    expect(report.over).toEqual(['/admin/reports', '/admin/settings']);
    expect(report.totalJsBytes).toBe(510_000);
    const orders = report.routes.find((r) => r.path === '/admin/orders')!;
    expect(orders).toMatchObject({ jsBytes: 140_000, budget: 150_000, jsAssets: 2 });
    const text = formatJsBudgetReport(report, { strict: true });
    expect(text).toContain('✗ /admin/reports');
    // Standard profile: a warning, not an error glyph (e2e smoke fails on ✗).
    expect(formatJsBudgetReport(report)).toContain('▲ /admin/reports');
    expect(formatJsBudgetReport(report)).not.toContain('✗');
    // API route handlers are not budgeted.
    const withApi = jsBudgetReport([{ path: '/api/health', file: 'app/api/health/route.ts', js_bytes: 900_000, client_assets: [] }]);
    expect(withApi.routes).toEqual([]);
    expect(text).toMatch(/260\.0 kB \/ +150\.0 kB +173%/);
    expect(text).toContain('2 route(s) over budget (PP-BUD-001)');
  });

  it('reads the v2 manifest from the build output', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-budget-'));
    dirs.push(dir);
    const file = join(dir, '__pledge_ps_manifest.json');
    expect(jsBudgetReportFromManifest(file)).toBeNull();
    writeFileSync(file, JSON.stringify({ schema_version: 2, routes: routes.map((r) => ({ ...r, file: 'x.js', capabilities: [] })) }));
    expect(jsBudgetReportFromManifest(file, { default: 300_000 })?.over).toEqual([]);
    writeFileSync(file, JSON.stringify({ schema_version: 1, routes: [] }));
    expect(jsBudgetReportFromManifest(file)).toBeNull();
  });

  it('reads transferred (brotli) sizes from manifest v3, raw next to them (ROADMAP-2 goal 105)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-budget-v3-'));
    dirs.push(dir);
    const file = join(dir, '__pledge_ps_manifest.json');
    const golden = JSON.parse(readFileSync(join(__dirname, '..', 'test', 'fixtures', 'contract-v3', 'manifest-v3.json'), 'utf-8'));
    writeFileSync(file, JSON.stringify(golden));
    const report = jsBudgetReportFromManifest(file, { routes: { '/orders': 30_000 } })!;
    const orders = report.routes.find((r) => r.path === '/orders')!;
    expect(orders).toMatchObject({ measure: 'brotli', jsBytes: 27_310, budget: 30_000, transfer: { raw: 98_213, gzip: 31_002, brotli: 27_310 } });
    expect(orders.status).toBe('warn');
    expect(formatJsBudgetReport(report)).toContain('(brotli; raw 98.2 kB, gzip 31.0 kB)');
    // budgets keyed by pledgestack patterns apply to pledgepack paths
    golden.routes[1].path = '/orders/:id';
    writeFileSync(file, JSON.stringify(golden));
    expect(jsBudgetReportFromManifest(file, { routes: { '/orders/[id]': 20_000 } })!.over).toEqual(['/orders/:id']);
  });
});
