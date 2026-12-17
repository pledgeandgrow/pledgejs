/**
 * Route groups and parallel slots resolve from a real app directory.
 *
 * - `(marketing)/layout.tsx` wrapped every page, `(shop)` ones included: route
 *   groups were dropped from the pattern the layout tree was built from.
 * - `dashboard/@modal/page.tsx` was also registered as a route at
 *   `/dashboard` and replaced the dashboard page; the layout's slots were
 *   empty when the slot directory was scanned after the layout's.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { scanAppDir } from './scanner';
import { resolveRoutes } from './resolver';
import { createRouter } from '../router/router';

let roots: string[] = [];
afterEach(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
  roots = [];
});

const config = { defaultRuntime: 'node' } as unknown as PledgeConfig;

async function app(files: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'pledge-resolver-'));
  roots.push(root);
  for (const f of files) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), 'export default function X() { return null; }\n');
  }
  const router = createRouter(resolveRoutes(await scanAppDir(root), config), config);
  const rel = (p: string) => relative(root, p).split(sep).join('/');
  return { router, rel };
}

describe('route groups', () => {
  it("a group's layout wraps only the pages in that group", async () => {
    const { router, rel } = await app([
      'layout.tsx',
      '(marketing)/layout.tsx',
      '(marketing)/about/page.tsx',
      '(shop)/layout.tsx',
      '(shop)/cart/page.tsx',
      '(shop)/products/[id]/page.tsx',
    ]);
    const chain = (path: string) => {
      const m = router.match(path);
      expect(m, path).not.toBeNull();
      return router.getLayouts(m!).map((l) => rel(l.filePath));
    };
    expect(chain('/cart')).toEqual(['layout.tsx', '(shop)/layout.tsx']);
    expect(chain('/products/7')).toEqual(['layout.tsx', '(shop)/layout.tsx']);
    expect(chain('/about')).toEqual(['layout.tsx', '(marketing)/layout.tsx']);
  });

  it('groups add nothing to the URL', async () => {
    const { router, rel } = await app(['(shop)/cart/page.tsx']);
    expect(rel(router.match('/cart')!.route.filePath)).toBe('(shop)/cart/page.tsx');
    expect(router.match('/(shop)/cart')).toBeNull();
  });
});

describe('parallel slots', () => {
  it('a slot page is not a route and does not replace its parent page', async () => {
    const { router, rel } = await app([
      'dashboard/layout.tsx',
      'dashboard/page.tsx',
      'dashboard/@modal/page.tsx',
      'dashboard/@stats/page.tsx',
    ]);
    const m = router.match('/dashboard')!;
    expect(rel(m.route.filePath)).toBe('dashboard/page.tsx');
    expect(router.routes.some((r) => rel(r.filePath).includes('@'))).toBe(false);

    const [layout] = router.getLayouts(m);
    expect(rel(layout.filePath)).toBe('dashboard/layout.tsx');
    expect(Object.fromEntries(Object.entries(layout.slots ?? {}).map(([k, v]) => [k, rel(v)]))).toEqual({
      modal: 'dashboard/@modal/page.tsx',
      stats: 'dashboard/@stats/page.tsx',
    });
  });
});
