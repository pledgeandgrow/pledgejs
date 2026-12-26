import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { PledgeConfig } from 'pledgestack-shared';
import { resolveRoutes } from './resolver';
import { scanAppDir } from './scanner';

const root = mkdtempSync(join(tmpdir(), 'pledge-scan-'));
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('page.mdx is a page, unless a page or route file is beside it', async () => {
  for (const file of ['guide/page.mdx', 'guide/notes.mdx', 'both/page.mdx', 'both/page.tsx', 'api/page.mdx', 'api/route.ts', 'other/layout.mdx']) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), '');
  }
  const routes = resolveRoutes(await scanAppDir(root), { defaultRuntime: 'node' } as PledgeConfig);
  expect(routes.map((r) => [r.pattern, r.mode, r.filePath.split(/[\\/]/).pop()]).sort()).toEqual([
    ['/api', 'api', 'route.ts'],
    ['/both', 'ssr', 'page.tsx'],
    ['/guide', 'ssr', 'page.mdx'],
  ]);
});
