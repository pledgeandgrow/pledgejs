// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { typegenCommand } from './typegen';

/** `pledge typegen`: the typed-routes declaration without a build. */
let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  vi.restoreAllMocks();
});

function app(files: Record<string, string>): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-typegen-'));
  dirs.push(root);
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(root, 'app', f, '..'), { recursive: true });
    writeFileSync(join(root, 'app', f), body);
  }
  return { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone' } as PledgeConfig;
}

describe('pledge typegen', () => {
  it('writes .pledge/__pledge_route_types.d.ts with routes, params and page search params', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const config = app({
      'page.tsx': 'export default function P() { return null; }\n',
      'orders/[id]/page.tsx': "export const search = defineSearchParams({});\nexport default definePage('/orders/:id', { search, component: () => null });\n",
    });
    const { path, problems } = await typegenCommand(config);
    expect(problems).toEqual([]);
    expect(path).toBe(join(config.rootDir, '.pledge', '__pledge_route_types.d.ts'));
    const dts = readFileSync(path, 'utf-8');
    expect(dts).toContain('"/orders/:id": {   id: string; };');
    expect(dts).toContain('"/orders/:id": SearchInputOf<typeof import("../app/orders/[id]/page").search>;');
    expect(log.mock.calls.join('\n')).toContain(join('.pledge', '__pledge_route_types.d.ts'));
  });

  it('reports a definePage() pattern that is not the page\'s route (exit code 1 in bin.ts)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const config = app({ 'orders/page.tsx': "export default definePage('/order', { component: () => null });\n" });
    const { problems } = await typegenCommand(config);
    expect(problems).toHaveLength(1);
    const out = error.mock.calls.join('\n');
    expect(out).toContain('definePage("/order") does not match its route "/orders"');
    expect(out).not.toContain(config.rootDir);
  });
});
