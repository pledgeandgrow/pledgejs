// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { PledgeConfig } from 'pledgestack-shared';
import { writeRouteTypes, watchRouteTypes, RouteTypesError } from './route-types';

/**
 * Typed routes: the generated declaration registers each page's `search`
 * schema next to its params, and checks `definePage()` patterns against the
 * file system. The type half is `typetests/typed-routes.typetest.tsx`, which
 * compiles against `typetests/typed-routes/route-types.d.ts` — generated
 * from `typetests/typed-routes/app` by the first test below.
 */
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURE = join(REPO, 'typetests/typed-routes');

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function config(rootDir: string): PledgeConfig {
  return {
    rootDir, appDir: 'app', publicDir: 'public', outDir: '.pledge',
    defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone',
  } as PledgeConfig;
}

function app(files: Record<string, string>): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-typed-routes-'));
  dirs.push(root);
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(root, 'app', f, '..'), { recursive: true });
    writeFileSync(join(root, 'app', f), body);
  }
  return config(root);
}

const plain = 'export default function P() { return null; }\n';
const registry = (dts: string, name: string) => {
  const start = dts.indexOf(`interface ${name} {`);
  return dts.slice(start, dts.indexOf('\n  }', start));
};

describe('typed routes codegen', () => {
  it('the committed typetests fixture matches the generator (run with UPDATE_TYPED_ROUTES_FIXTURE=1 to refresh)', async () => {
    const committed = join(FIXTURE, 'route-types.d.ts');
    const tmp = mkdtempSync(join(tmpdir(), 'pledge-typed-fixture-'));
    dirs.push(tmp);
    // Same directory as the committed file, so the import specifiers match.
    const out = process.env.UPDATE_TYPED_ROUTES_FIXTURE === '1' ? committed : join(FIXTURE, `.route-types.${process.pid}.d.ts`);
    try {
      await writeRouteTypes(config(FIXTURE), out);
      const generated = readFileSync(out, 'utf-8');
      expect(existsSync(committed)).toBe(true);
      expect(readFileSync(committed, 'utf-8').replace(/\r\n/g, '\n')).toBe(generated.replace(/\r\n/g, '\n'));
      expect(registry(generated, 'PledgeStackRouteSearch')).toContain('"/orders": SearchInputOf<typeof import("./app/orders/page").search>;');
    } finally {
      if (out !== committed) rmSync(out, { force: true });
    }
  });

  it('registers the search schema of pages that export `search`, and only those', async () => {
    const c = app({
      'page.tsx': plain,
      'orders/page.tsx': "export const search = defineSearchParams({});\nexport default definePage('/orders', { search, component: () => null });\n",
      'reports/page.tsx': "const s = defineSearchParams({});\nexport { s as search };\nexport default function P() { return null; }\n",
      '(admin)/users/page.tsx': "export let search = x;\nexport default function P() { return null; }\n",
      'blog/[slug]/page.tsx': "const searchTerm = 1;\nexport { searchTerm };\nexport default function P() { return null; }\n",
      'legacy/page.jsx': 'export const search = x;\nexport default function P() { return null; }\n',
      'api/items/route.ts': 'export const search = 1;\nexport function GET() { return new Response(); }\n',
    });
    const dts = readFileSync(await writeRouteTypes(c), 'utf-8');
    const reg = registry(dts, 'PledgeStackRouteSearch');
    expect(reg).toContain('"/orders": SearchInputOf<typeof import("../app/orders/page").search>;');
    expect(reg).toContain('"/reports": SearchInputOf<typeof import("../app/reports/page").search>;');
    // Route groups are stripped from the key but kept in the module path.
    expect(reg).toContain('"/users": SearchInputOf<typeof import("../app/(admin)/users/page").search>;');
    expect(reg).not.toContain('/blog');
    expect(reg).not.toContain('/legacy');
    expect(reg).not.toContain('/api');
    expect(reg).not.toMatch(/"\/":/);
    expect(dts).toContain('export type SearchInputOf<D> =');
  });

  it('fails when a definePage() pattern is not the page\'s route, after writing the types', async () => {
    const c = app({
      'orders/[id]/page.tsx': "export default definePage('/order/:id', { component: () => null });\n",
      'files/[...key]/page.tsx': "export default definePage('/files/*key', { component: () => null });\n",
      '(shop)/cart/page.tsx': 'export default definePage("/cart", { component: () => null });\n',
    });
    const err = await writeRouteTypes(c).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RouteTypesError);
    expect((err as RouteTypesError).problems).toHaveLength(1);
    expect((err as RouteTypesError).problems[0]).toMatch(/definePage\("\/order\/:id"\) does not match its route "\/orders\/:id"/);
    expect(existsSync(join(c.rootDir, '.pledge', '__pledge_route_types.d.ts'))).toBe(true);
  });

  it('the dev watcher reports a mismatched definePage() pattern without stopping', async () => {
    const c = app({ 'orders/page.tsx': "export default definePage('/ordrs', { component: () => null });\n" });
    const errors: unknown[] = [];
    const w = watchRouteTypes(c, { debounceMs: 20, onError: (e) => errors.push(e) });
    try {
      await w.ready;
    } finally {
      w.close();
    }
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(RouteTypesError);
    expect(readFileSync(join(c.rootDir, '.pledge', '__pledge_route_types.d.ts'), 'utf-8')).toContain('"/orders": Record<string, never>;');
  });
});
