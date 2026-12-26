/**
 * buildContractV3 end to end with a stand-in binary: pledgepack is mocked to
 * write the golden manifest v3, everything pledgejs does around it is real
 * (entry generation, policy v2, manifest validation, route-assets table).
 * The real-binary proof is scripts/contract-e2e.mjs.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const FIX = join(__dirname, '..', 'test', 'fixtures', 'contract-v3');
const state: { manifest: string; root: string } = { manifest: 'manifest-v3.json', root: '' };

vi.mock('./binary-resolver', () => ({
  resolveBinary: vi.fn(() => 'C:\\fake\\pledge.exe'),
  usesContractV3: vi.fn(() => true),
  pledgepackBinaryVersion: vi.fn(() => '0.5.0'),
  CONTRACT_V3_PLEDGEPACK_VERSION: '0.5.0',
  runPledgepack: vi.fn(async (args: string[]) => {
    const out = args[args.indexOf('--out-dir') + 1];
    mkdirSync(join(state.root, out), { recursive: true });
    copyFileSync(join(FIX, state.manifest), join(state.root, out, '__pledge_ps_manifest.json'));
  }),
}));

import { pledgepackAdapter } from './index';
import { runPledgepack } from './binary-resolver';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function app(): string {
  const root = mkdtempSync(join(tmpdir(), 'pledge-v3b-'));
  dirs.push(root);
  const files: Record<string, string> = {
    'app/layout.tsx': 'export default function L({ children }: { children: unknown }) { return children; }',
    'app/orders/page.tsx': "import OrdersTable from './OrdersTable.island';\nexport default function P() { return OrdersTable; }",
    'app/orders/OrdersTable.island.tsx': 'export default function OrdersTable() { return null; }',
  };
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  mkdirSync(join(root, '.pledge', '__pledge__'), { recursive: true });
  writeFileSync(join(root, '.pledge', '__pledge__', 'client.js'), '// stale v2 bundle');
  return root;
}

describe('buildContractV3', () => {
  it('writes entries + policy v2, validates manifest v3 and writes the route-assets table', async () => {
    const root = app();
    state.root = root;
    const config = { rootDir: root, appDir: 'app', outDir: '.pledge', security: 'strict' } as Parameters<typeof pledgepackAdapter.build>[0];
    const res = await pledgepackAdapter.build(config);
    expect(res.error).toBeUndefined();
    expect(res.success).toBe(true);
    const args = vi.mocked(runPledgepack).mock.calls.at(-1)![0] as string[];
    const policy = JSON.parse(readFileSync(args[args.indexOf('--policy') + 1], 'utf-8'));
    expect(policy.schema_version).toBe(2);
    expect(policy.entries.map((e: { id: string }) => e.id)).toEqual(['runtime', 'route:/orders']);
    expect(existsSync(join(root, '.pledge/gen/client/routes/orders.tsx'))).toBe(true);
    const assets = JSON.parse(readFileSync(join(root, '.pledge', '__pledge__', 'route-assets.json'), 'utf-8'));
    expect(assets.pages['app/orders/page.tsx'].scripts[0].url).toBe('/__pledge__/client/runtime.d4e5f6.js');
    // single client build: the esbuild bundle is gone
    expect(existsSync(join(root, '.pledge', '__pledge__', 'client.js'))).toBe(false);
  });

  // ROADMAP-2 goal 109: .mdx routes are pledgepack server entries too — no esbuild pass.
  it('hands .mdx routes to pledgepack as generated server entries (no esbuild)', async () => {
    const root = app();
    state.root = root;
    mkdirSync(join(root, 'app', 'docs'), { recursive: true });
    // Content beside a page, and the middleware under a name of its own.
    writeFileSync(join(root, 'app', 'orders', 'page.mdx'), '# Not a page\n');
    mkdirSync(join(root, 'server'), { recursive: true });
    writeFileSync(join(root, 'server', 'guard.ts'), 'export default () => ({ next: true });\n');
    writeFileSync(join(root, 'app', 'docs', 'page.mdx'), '---\ntitle: Docs\n---\n# Hello MDX\n\nSome **bold** text.\n');
    const res = await pledgepackAdapter.build({ rootDir: root, appDir: 'app', outDir: '.pledge', security: 'strict', middlewarePath: 'server/guard.ts' } as Parameters<typeof pledgepackAdapter.build>[0]);
    expect(res.error).toBeUndefined();
    const args = vi.mocked(runPledgepack).mock.calls.at(-1)![0] as string[];
    const policy = JSON.parse(readFileSync(args[args.indexOf('--policy') + 1], 'utf-8'));
    const entries = policy.server.entries as Array<{ id: string; file: string }>;
    expect(entries).toContainEqual({ id: 'server:route:app/docs/page.mdx', file: '.pledge/gen/server/app/docs/page.mdx.js' });
    expect(entries).toContainEqual({ id: 'server:route:app/orders/page.tsx', file: 'app/orders/page.tsx' });
    expect(entries).toContainEqual({ id: 'server:module:server/guard.ts', file: 'server/guard.ts' });
    expect(entries.map((e) => e.id).join()).not.toContain('orders/page.mdx');
    const generated = readFileSync(join(root, '.pledge/gen/server/app/docs/page.mdx.js'), 'utf-8');
    expect(generated).toContain('<h1>Hello MDX</h1>');
    expect(generated).toContain('export const frontmatter = {"title":"Docs"}');
    // Plain JS importing only react: nothing for esbuild to do, and esbuild did not write a server bundle.
    expect([...generated.matchAll(/from '([^']+)'/g)].map((m) => m[1])).toEqual(['react']);
    expect(existsSync(join(root, '.pledge', 'server', 'docs', 'page.js'))).toBe(false);
  });

  it('fails the build when pledgepack writes a v2 manifest', async () => {
    const root = app();
    state.root = root;
    const m = JSON.parse(readFileSync(join(FIX, 'manifest-v3.json'), 'utf-8'));
    m.schema_version = 2;
    const tmp = join(root, 'v2.json');
    writeFileSync(tmp, JSON.stringify(m));
    vi.mocked(runPledgepack).mockImplementationOnce(async (a: string[] = []) => {
      const out = a[a.indexOf('--out-dir') + 1];
      mkdirSync(join(root, out), { recursive: true });
      copyFileSync(tmp, join(root, out, '__pledge_ps_manifest.json'));
    });
    const res = await pledgepackAdapter.build({ rootDir: root, appDir: 'app', outDir: '.pledge', security: 'strict' } as Parameters<typeof pledgepackAdapter.build>[0]);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/older than required|requires v3/);
  });
});
