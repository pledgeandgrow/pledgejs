import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createBuildPolicy } from './policy';
import { collectRouteSecurityFacts, devSecurityPanel, grantedCapabilities, scanRouteSource, securityPanelData } from './security-panel';

const ORDERS_PAGE = `
import { createRepository, loadTable } from '@pledgestack/kit';
export default async function OrdersPage({ searchParams }) {
  const ctx = await requireContext();
  ordersPermissions.assert(ctx.user, 'orders.read');
  const state = ordersTable.parse(searchParams);
  return ordersPermissions.can(ctx.user, 'orders.create') ? null : null;
}`;
const ORDERS_ROUTE = `
export const refund = action({ name: 'orders.refund', input: Refund, permission: 'orders.refund', permissions }, fn);
export async function GET(request) { const state = ordersTable.parse(new URL(request.url).searchParams); }
export async function POST(request) { return refund.handleRequest(request, ctx); }
const hook = webhook('stripe', handler, { secret });`;

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe('devtools security panel data (ROADMAP goal 86)', () => {
  it('scans route source for permission checks and validated inputs', () => {
    expect(scanRouteSource(ORDERS_PAGE)).toEqual({ permissions: ['orders.create', 'orders.read'], validatedInputs: ['searchParams:ordersTable'] });
    expect(scanRouteSource(ORDERS_ROUTE)).toEqual({
      permissions: ['orders.refund'],
      validatedInputs: ['action:Refund', 'request:refund', 'searchParams:ordersTable', 'webhook:stripe'],
    });
  });

  it('produces per-route capabilities, permissions, validated inputs and shipped JS', () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-panel-'));
    dirs.push(root);
    mkdirSync(join(root, 'app/orders'), { recursive: true });
    mkdirSync(join(root, 'app/api/orders'), { recursive: true });
    mkdirSync(join(root, 'app/reports'), { recursive: true });
    writeFileSync(join(root, 'app/orders/page.tsx'), ORDERS_PAGE);
    writeFileSync(join(root, 'app/api/orders/route.ts'), ORDERS_ROUTE);
    writeFileSync(join(root, 'app/reports/page.tsx'), 'export default function R() { return null }');
    const facts = collectRouteSecurityFacts(root);
    expect(Object.keys(facts).sort()).toEqual(['app/api/orders/route.ts', 'app/orders/page.tsx', 'app/reports/page.tsx']);

    const policy = createBuildPolicy(
      { rootDir: root, appDir: 'app', security: 'strict', capabilities: { modules: { 'app/orders/**': ['db'], 'app/api/**': ['db', 'net:api.stripe.com'] } }, jsBudgets: { default: 100_000 } },
      { routeCapabilities: {} },
    );
    expect(grantedCapabilities('app/orders/page.tsx', policy)).toEqual(['db']);
    expect(grantedCapabilities('app/reports/page.tsx', policy)).toEqual([]); // strict: nothing by default

    const panel = securityPanelData({
      policy,
      facts,
      routes: [
        { path: '/orders', file: 'app/orders/page.tsx', js_bytes: 42_000, capabilities: ['db'], client_assets: [{ file: 'datatable.js', bytes: 42_000, kind: 'js', integrity: 'sha384-A' }] },
        { path: '/api/orders', file: 'app/api/orders/route.ts', js_bytes: 0, capabilities: ['db', 'net:api.stripe.com'], client_assets: [] },
        { path: '/reports', file: 'app/reports/page.tsx', js_bytes: 180_000, capabilities: ['db', 'fs:read'], client_assets: [] },
      ],
    });
    expect(panel.map((r) => r.path)).toEqual(['/api/orders', '/orders', '/reports']);
    const orders = panel[1];
    expect(orders).toMatchObject({
      capabilities: { used: ['db'], granted: ['db'], ungranted: [] },
      permissions: ['orders.create', 'orders.read'],
      validatedInputs: ['searchParams:ordersTable'],
      js: { bytes: 42_000, budget: 100_000, assets: ['datatable.js'], overBudget: false },
      warnings: [],
    });
    expect(panel[0].validatedInputs).toContain('webhook:stripe');
    const reports = panel[2];
    expect(reports.capabilities.ungranted).toEqual(['db', 'fs:read']);
    expect(reports.warnings).toEqual([
      'uses ungranted capabilities: db, fs:read',
      'ships 180000 bytes of JS (budget 100000)',
      'reads data but checks no permission',
    ]);
  });
});

describe('devSecurityPanel (ROADMAP-2 goal 122: what pledge dev serves to the Security panel)', () => {
  const root = mkdtempSync(join(tmpdir(), 'pledge-devpanel-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'app', 'orders'), { recursive: true });
  mkdirSync(join(root, '.pledge'), { recursive: true });
  writeFileSync(join(root, 'app', 'orders', 'page.tsx'), ORDERS_PAGE);
  writeFileSync(join(root, '.pledge', 'build-policy.json'), JSON.stringify({ mode: 'strict', capabilities: { modules: { 'app/orders/page.tsx': ['db'] }, packages: {}, default_app: [], default_package: [] }, js_budgets: { routes: {} } }));
  const input = { rootDir: root, appDir: 'app', outDir: 'dist', pages: [{ path: '/orders', pageFile: 'app/orders/page.tsx' }], declaredCapabilities: { 'app/orders/page.tsx': ['db', 'net'] } };

  it('without a build: the pages, declared capabilities, the dev policy and the source scan', () => {
    const panel = devSecurityPanel(input);
    expect(panel.source).toBe('dev');
    expect(panel.mode).toBe('strict');
    expect(panel.routes).toHaveLength(1);
    expect(panel.routes[0].capabilities).toEqual({ used: ['db', 'net'], granted: ['db'], ungranted: ['net'] });
    expect(panel.routes[0].permissions).toEqual(['orders.create', 'orders.read']);
    expect(panel.routes[0].validatedInputs).toEqual(['searchParams:ordersTable']);
    expect(panel.routes[0].js.bytes).toBe(0);
  });

  it('after pledge build: used capabilities and shipped JS from the manifest', () => {
    mkdirSync(join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, 'dist', '__pledge_ps_manifest.json'), JSON.stringify({ routes: [{ path: '/orders', file: 'app/orders/page.tsx', js_bytes: 999_999, client_assets: [{ file: 'a.js' }], capabilities: ['db'] }] }));
    const panel = devSecurityPanel(input);
    expect(panel.source).toBe('build');
    expect(panel.routes[0].capabilities.ungranted).toEqual([]);
    expect(panel.routes[0].js).toMatchObject({ bytes: 999_999, assets: ['a.js'], overBudget: true });
    expect(panel.routes[0].warnings.join(' ')).toMatch(/ships 999999 bytes/);
  });

  it('a missing or malformed policy gives an empty grant set, not a crash', () => {
    const bare = mkdtempSync(join(tmpdir(), 'pledge-devpanel-bare-'));
    try {
      writeFileSync(join(bare, 'x'), '');
      const panel = devSecurityPanel({ ...input, rootDir: bare });
      expect(panel.mode).toBe('unknown');
      expect(panel.routes[0].capabilities.ungranted).toEqual(['db', 'net']);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });
});
