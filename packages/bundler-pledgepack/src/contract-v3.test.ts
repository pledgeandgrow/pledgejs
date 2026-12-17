/**
 * CONTRACT-V3 pledgejs side (ROADMAP-2 goals 101–104, 107–108): entry
 * planning, policy v2, manifest v3 validation against pledgepack's golden
 * files (test/fixtures/contract-v3, copied byte for byte), and the per-route
 * asset table the server injects.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { islandImports, planClientEntries, readHydrationMode, toPledgepackPath, writeClientEntries } from './entries';
import { validateRouteManifest, type ManifestV3 } from './manifest';
import { createBuildPolicyV2, validateBuildPolicy } from './policy';
import { routeAssetsFromManifest } from './route-assets';
import { formatDiagnostics, parseDiagnostics } from './diagnostics';

const FIX = join(__dirname, '..', 'test', 'fixtures', 'contract-v3');
const golden = (f: string) => JSON.parse(readFileSync(join(FIX, f), 'utf-8'));

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'pledge-v3-'));
  dirs.push(root);
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}

describe('route paths and page markers', () => {
  it('maps pledgestack patterns to pledgepack paths', () => {
    expect(toPledgepackPath('/')).toBe('/');
    expect(toPledgepackPath('/orders/[id]')).toBe('/orders/:id');
    expect(toPledgepackPath('/docs/[...slug]')).toBe('/docs/*slug');
    expect(toPledgepackPath('/docs/[[...slug]]')).toBe('/docs/*slug');
  });
  it('reads export const hydration', () => {
    expect(readHydrationMode(`export const hydration = 'islands';`)).toBe('islands');
    expect(readHydrationMode(`export const hydration: HydrationMode = "none"`)).toBe('none');
    expect(readHydrationMode(`const hydration = 'none'`)).toBeNull();
  });
  it('finds island imports', () => {
    expect(islandImports(`import OrdersTable from './OrdersTable.island';\nimport x from './x';\nconst L = import('./Chart.island.tsx');`)).toEqual(['./OrdersTable.island', './Chart.island.tsx']);
  });
});

describe('planClientEntries', () => {
  const files = {
    'app/layout.tsx': 'export default function L({children}){return children}',
    'app/page.tsx': 'export default function Home(){return null}',
    'app/orders/page.tsx': `import OrdersTable from './OrdersTable.island';\nexport const hydration = 'islands';\nexport default function P(){return null}`,
    'app/orders/OrdersTable.island.tsx': 'export default function OrdersTable(){return null}',
    'app/orders/[id]/page.tsx': 'export default function O(){return null}',
    'app/orders/[id]/loading.tsx': 'export default function L(){return null}',
    'app/about/page.tsx': `export const hydration = 'none';\nexport default function A(){return null}`,
    'app/legal/page.tsx': `export const hydration = 'islands';\nexport default function A(){return null}`,
    'app/api/orders/route.ts': 'export function GET(){}',
  };

  it('plans runtime, per-route and per-island entries matching the golden policy shape', () => {
    const root = app(files);
    const plan = planClientEntries(root, 'app');
    expect(plan.entries.map((e) => e.id)).toEqual(['runtime', 'route:/', 'route:/orders/:id', 'island:OrdersTable']);
    const g = golden('build-policy-v2.json');
    expect(plan.entries.find((e) => e.id === 'runtime')).toEqual(g.entries[0]);
    expect(plan.entries.find((e) => e.id === 'island:OrdersTable')).toEqual(g.entries[2]);
    const byFile = Object.fromEntries(plan.pages.map((p) => [p.pageFile, p]));
    expect(byFile['app/orders/page.tsx'].entries).toEqual(['runtime', 'island:OrdersTable']);
    // goal 104: zero-JS pages
    expect(byFile['app/about/page.tsx'].entries).toEqual([]);
    expect(byFile['app/legal/page.tsx'].entries).toEqual([]);
    // the API route is not a page
    expect(plan.pages.some((p) => p.pageFile.includes('api'))).toBe(false);
  });

  it('a route-group page imports only its own group\'s layout; slot pages are not routes', () => {
    const page = 'export default function P() { return null; }\n';
    const root = app({
      'app/layout.tsx': page,
      'app/(shop)/layout.tsx': page,
      'app/(shop)/cart/page.tsx': page,
      'app/(marketing)/layout.tsx': page,
      'app/(marketing)/about/page.tsx': page,
      'app/dashboard/page.tsx': page,
      'app/dashboard/@modal/page.tsx': page,
    });
    const plan = planClientEntries(root, 'app');
    const cart = Object.entries(plan.files).find(([f]) => f.endsWith('routes/cart.tsx'))?.[1] ?? '';
    expect(cart).toContain('"/cart": { type: "page"');
    expect(cart).toContain('dir: "/(shop)/cart"');
    expect(cart).toContain('"layout:/"');
    expect(cart).toContain('"layout:/(shop)"');
    expect(cart).not.toContain('marketing');
    expect(plan.pages.some((p) => p.pageFile.includes('@modal'))).toBe(false);
  });

  it('route entries import only their page and its ancestor conventions (goal 102)', () => {
    const root = app(files);
    const plan = planClientEntries(root, 'app');
    const order = plan.files['.pledge/gen/client/routes/orders_id.tsx'];
    expect(order).toContain(`"/orders/[id]": { type: "page"`);
    expect(order).toContain(`"layout:/"`);
    expect(order).toContain(`"loading:/orders/[id]"`);
    expect(order).not.toContain('app/page');
    expect(order).not.toContain('about');
    const home = plan.files['.pledge/gen/client/routes/index.tsx'];
    expect(home).not.toContain('orders');
    writeClientEntries(root, plan);
    expect(readFileSync(join(root, '.pledge/gen/client/islands/OrdersTable.tsx'), 'utf-8')).toContain(`mountIsland("OrdersTable", Island)`);
  });

  it('policy v2 built from the plan validates and has the golden keys', () => {
    const root = app(files);
    const plan = planClientEntries(root, 'app');
    const policy = createBuildPolicyV2({ rootDir: root, appDir: 'app', security: 'strict', jsBudgets: { routes: { '/orders/[id]': 120000 } } }, { entries: plan.entries });
    expect(validateBuildPolicy(policy)).toEqual([]);
    expect(policy.js_budgets).toMatchObject({ measure: 'brotli', routes: { '/orders/:id': 120000 } });
    const g = golden('build-policy-v2.json');
    for (const k of Object.keys(g)) if (k !== 'server') expect(policy).toHaveProperty(k);
  });

  it('refuses two different islands with one name', () => {
    const root = app({
      'app/a/page.tsx': `import X from './X.island';\nexport const hydration='islands';`,
      'app/a/X.island.tsx': '',
      'app/b/page.tsx': `import X from './X.island';\nexport const hydration='islands';`,
      'app/b/X.island.tsx': '',
    });
    expect(() => planClientEntries(root, 'app')).toThrow(/island names must be unique/);
  });

  it('plans sprout entries that call mountSprout (docs/design/html-renderer-and-sprouts.md)', () => {
    expect(islandImports(`import T from './Total.sprout';\nconst C = import('./Chart.sprout.tsx');`)).toEqual(['./Total.sprout', './Chart.sprout.tsx']);
    const root = app({
      'app/layout.tsx': 'export default function L({children}){return children}',
      'app/orders/page.tsx': `import Total from './Total.sprout';\nexport default function P(){return null}`,
      'app/orders/Total.sprout.tsx': '',
      'app/about/page.tsx': 'export default function A(){return null}',
    });
    const plan = planClientEntries(root, 'app', { render: 'html' });
    const byFile = Object.fromEntries(plan.pages.map((p) => [p.pageFile, p]));
    // render: 'html' pages default to sprout-only hydration; no sprouts → no JS at all.
    expect(byFile['app/orders/page.tsx']).toMatchObject({ hydration: 'islands', entries: ['runtime', 'island:Total'] });
    expect(byFile['app/about/page.tsx']).toMatchObject({ hydration: 'islands', entries: [] });
    expect(plan.entries.map((e) => e.id)).not.toContain('route:/orders');
    expect(plan.files['.pledge/gen/client/islands/Total.tsx']).toContain('mountSprout("Total", Sprout)');
    // The sprout runtime without React; html pages' runtime entry imports nothing.
    expect(plan.files['.pledge/gen/client/islands/Total.tsx']).toContain('import { mountSprout } from "pledgestack/sprout";');
    expect(plan.files['.pledge/gen/client/runtime.tsx']).not.toMatch(/\bimport\b/);
    // Keeps the extension (pledgepack dev resolves extensionless imports as .tsx).
    expect(plan.files['.pledge/gen/client/islands/Total.tsx']).toContain('import Sprout from "../../../../app/orders/Total.sprout.tsx";');
  });

  it('loads React in the runtime entry only when a route entry or an *.island file needs it', () => {
    const sproutsOnly = app({
      'app/login/page.tsx': `import G from './GuardFields.sprout';\nexport const hydration = 'islands';\nexport default function P(){return null}`,
      'app/login/GuardFields.sprout.ts': '',
      'app/orders/page.tsx': `export const hydration = 'none';\nexport default function O(){return null}`,
    });
    const plan = planClientEntries(sproutsOnly, 'app');
    expect(plan.pages.find((p) => p.pageFile === 'app/login/page.tsx')?.entries).toEqual(['runtime', 'island:GuardFields']);
    expect(plan.files['.pledge/gen/client/runtime.tsx']).not.toMatch(/\bimport\b/);

    const withIsland = app({
      'app/login/page.tsx': `import G from './GuardFields.sprout';\nimport C from './Chart.island';\nexport const hydration = 'islands';\nexport default function P(){return null}`,
      'app/login/GuardFields.sprout.ts': '',
      'app/login/Chart.island.tsx': '',
    });
    expect(planClientEntries(withIsland, 'app').files['.pledge/gen/client/runtime.tsx']).toContain('initPledgeHydration');

    const withRoute = app({
      'app/page.tsx': 'export default function H(){return null}',
      'app/login/page.tsx': `import G from './GuardFields.sprout';\nexport const hydration = 'islands';\nexport default function P(){return null}`,
      'app/login/GuardFields.sprout.ts': '',
    });
    expect(planClientEntries(withRoute, 'app').files['.pledge/gen/client/runtime.tsx']).toContain('initPledgeHydration');
  });

  it("refuses hydration 'full' on render: 'html' pages", () => {
    const root = app({ 'app/page.tsx': `export const hydration = 'full';\nexport default function P(){return null}` });
    expect(() => planClientEntries(root, 'app', { render: 'html' })).toThrow(/render: 'html' pages render without React/);
  });
});

describe('golden files', () => {
  it('the golden diagnostics v2 parse and render with file:line and frame', () => {
    const d = parseDiagnostics(golden('diagnostics-v2.json'));
    expect(d.schema_version).toBe(2);
    expect(d.diagnostics.map((x) => x.code)).toContain('PP-BND-002');
    const first = d.diagnostics[0];
    expect(first).toMatchObject({ file: 'app/orders/page.tsx', line: 12, column: 5, docs: 'PP-CAP-001' });
    const text = formatDiagnostics(d);
    expect(text).toContain('in app/orders/page.tsx:12:5');
    expect(text).toContain('> 12 | const r = report();');
    expect(text).toMatch(/PP-SEC-003[\s\S]*fix: remove the key/);
  });
  it('the golden policy v2 validates', () => {
    expect(validateBuildPolicy(golden('build-policy-v2.json'))).toEqual([]);
  });
  it('rejects a v2 policy with a route entry without routes', () => {
    const g = golden('build-policy-v2.json');
    g.entries[1].routes = [];
    expect(validateBuildPolicy(g).join()).toMatch(/lists no routes/);
  });
  it('the golden manifest v3 validates strictly', () => {
    const r = validateRouteManifest(golden('manifest-v3.json'), { strict: true });
    expect(r.errors).toEqual([]);
  });
  it('rejects a manifest v3 whose route names an unknown entry or unsafe chunk', () => {
    const g = golden('manifest-v3.json');
    g.routes[1].entries.push('island:Nope');
    g.entries.runtime.file = '../evil.js';
    const r = validateRouteManifest(g, { strict: true });
    expect(r.errors.join('\n')).toMatch(/entries must list ids/);
    expect(r.errors.join('\n')).toMatch(/runtime.*safe relative path/);
  });
  it('rejects a server entry outside server/', () => {
    const g = golden('manifest-v3.json');
    g.server.entries['server:main'].file = 'client/main.js';
    expect(validateRouteManifest(g, { strict: true }).errors.join()).toMatch(/under server\//);
  });
});

describe('routeAssetsFromManifest (goals 101, 104, 107, 108)', () => {
  const plan = {
    pages: [
      { pageFile: 'app/orders/page.tsx', path: '/orders', hydration: 'full' as const, entries: ['runtime', 'route:/orders', 'island:OrdersTable'] },
      { pageFile: 'app/about/page.tsx', path: '/about', hydration: 'none' as const, entries: [] },
    ],
  };
  it('lists entry scripts, modulepreloads and css with integrity; zero-JS pages get nothing', () => {
    const m = golden('manifest-v3.json') as ManifestV3;
    const a = routeAssetsFromManifest(m, plan);
    const orders = a.pages['app/orders/page.tsx'];
    expect(orders.scripts.map((s) => s.url)).toEqual([
      '/__pledge__/client/runtime.d4e5f6.js',
      '/__pledge__/client/route-orders.3f9a1c.js',
      '/__pledge__/client/island-OrdersTable.9d8e7f.js',
    ]);
    expect(orders.preload.map((s) => s.url)).toEqual(['/__pledge__/client/vendor.a1b2c3.js']);
    expect(orders.styles.map((s) => s.url)).toEqual(['/__pledge__/client/route-orders.77aa11.css']);
    expect(orders.scripts.every((s) => s.integrity.startsWith('sha384-'))).toBe(true);
    expect(orders.js.brotli).toBe(27310);
    expect(a.pages['app/about/page.tsx'].scripts).toEqual([]);
    expect(a.integrity['/__pledge__/client/chart.5e6f.js']).toMatch(/^sha384-/);
  });
  it('fails when a planned entry is missing from the manifest', () => {
    const m = golden('manifest-v3.json') as ManifestV3;
    m.routes[1].entries = ['runtime'];
    expect(() => routeAssetsFromManifest(m, plan)).toThrow(/lacks entries/);
  });
});
