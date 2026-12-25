/**
 * ROADMAP-2 goals 113/114/119: `pledge dev` writes a CONTRACT-V3 policy v2
 * (entries, `dev` block with live diagnostics, Fast Refresh and allowed
 * hosts) and the dev route table, from the same entry plan as `pledge build`.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PledgeConfig } from 'pledgestack-shared';
import { devAllowedHosts, prepareDevPolicyArgs } from './index';
import { devRouteAssetsFromPlan } from './route-assets';
import { planClientEntries } from './entries';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function app(): string {
  const root = mkdtempSync(join(tmpdir(), 'pledge-dev-policy-'));
  dirs.push(root);
  mkdirSync(join(root, 'app', 'about'), { recursive: true });
  writeFileSync(join(root, 'app', 'layout.tsx'), 'export default function L({ children }) { return children; }');
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function P() { return null; }');
  writeFileSync(join(root, 'app', 'about', 'page.tsx'), "export const hydration = 'none';\nexport default function A() { return null; }");
  return root;
}

describe('pledge dev policy v2', () => {
  it('writes policy v2 with the dev block and the dev route table', () => {
    const root = app();
    const args = prepareDevPolicyArgs({ rootDir: root, appDir: 'app', outDir: '.pledge' } as PledgeConfig, { hostname: 'dev.localhost' });
    expect(args).toEqual(['--framework', 'pledgestack', '--policy', join(root, '.pledge', 'build-policy.json')]);
    const policy = JSON.parse(readFileSync(join(root, '.pledge', 'build-policy.json'), 'utf-8'));
    expect(policy.schema_version).toBe(2);
    expect(policy.client_entries).toBeUndefined();
    expect(policy.dev).toEqual({ live_diagnostics: true, allowed_hosts: ['localhost', '127.0.0.1', 'dev.localhost'], fast_refresh: true });
    expect(policy.entries.map((e: { id: string }) => e.id)).toEqual(['runtime', 'route:/']);
    const table = JSON.parse(readFileSync(join(root, '.pledge', 'dev-route-assets.json'), 'utf-8'));
    expect(table).toEqual({
      version: 1,
      fastRefresh: true,
      pages: {
        'app/about/page.tsx': { path: '/about', hydration: 'none', scripts: [] },
        'app/page.tsx': { path: '/', hydration: 'full', scripts: ['/.pledge/gen/client/runtime.tsx', '/.pledge/gen/client/routes/index.tsx'] },
      },
    });
    // The generated entries exist for pledgepack to serve.
    expect(readFileSync(join(root, '.pledge', 'gen', 'client', 'routes', 'index.tsx'), 'utf-8')).toContain('hydrateRouteEntry');
  });

  it('allowed hosts: loopback names plus the bind host, never a wildcard', () => {
    expect(devAllowedHosts()).toEqual(['localhost', '127.0.0.1']);
    expect(devAllowedHosts('0.0.0.0')).toEqual(['localhost', '127.0.0.1']);
    expect(devAllowedHosts('::')).toEqual(['localhost', '127.0.0.1']);
    expect(devAllowedHosts('[::1]')).toEqual(['localhost', '127.0.0.1', '::1']);
    expect(devAllowedHosts('Box.Local')).toEqual(['localhost', '127.0.0.1', 'box.local']);
    expect(devAllowedHosts('box.local', ['Box.local', 'shop.test', '*.test'])).toEqual(['localhost', '127.0.0.1', 'box.local', 'shop.test']);
  });

  it('refuses a plan naming an unknown entry', () => {
    const root = app();
    const plan = planClientEntries(root, 'app');
    expect(() => devRouteAssetsFromPlan({ ...plan, entries: [] })).toThrow(/unknown entry/);
  });
});
