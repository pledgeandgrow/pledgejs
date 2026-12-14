import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import ts from 'typescript';
import { writeRouteTypes } from './route-types';

// ROADMAP-2 goal 125: the generated declaration fills the PledgeStackRoutes
// registry that types <Link href>, redirect() and route()
// (typetests/route-href.typetest.tsx checks the types themselves).
let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function app(files: string[]): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-route-types-'));
  dirs.push(root);
  for (const f of files) {
    mkdirSync(join(root, 'app', f, '..'), { recursive: true });
    writeFileSync(join(root, 'app', f), 'export default function P() { return null; }\n');
  }
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge',
    defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone',
  } as PledgeConfig;
}

describe('writeRouteTypes registry', () => {
  it('registers every page route with its params, without groups or API routes', async () => {
    const config = app([
      'page.tsx',
      'blog/[slug]/page.tsx',
      'shop/[category]/[id]/page.tsx',
      'docs/[...path]/page.tsx',
      '(marketing)/pricing/page.tsx',
      'layout.tsx',
      'api/items/route.ts',
    ]);
    const file = await writeRouteTypes(config);
    const dts = readFileSync(file, 'utf-8');
    const registry = dts.slice(dts.indexOf('interface PledgeStackRoutes {'));
    expect(dts).toContain('declare global {');
    expect(registry).toContain('"/": Record<string, never>;');
    expect(registry).toContain('"/blog/:slug": {   slug: string; };');
    expect(registry).toContain('"/shop/:category/:id": {   category: string;   id: string; };');
    expect(registry).toContain('"/docs/*path": {   path: string[]; };');
    expect(registry).toContain('"/pricing": Record<string, never>;');
    expect(registry).not.toContain('/api/items');
    expect(registry).not.toContain('(marketing)');
  });

  it('is a valid declaration file (RouteMap keys used to be template literals, a syntax error)', async () => {
    const config = app(['page.tsx', 'blog/[slug]/page.tsx', 'docs/[...path]/page.tsx']);
    const file = await writeRouteTypes(config);
    const program = ts.createProgram([file], { noResolve: true, noLib: true, types: [] });
    expect(program.getSyntacticDiagnostics().map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);
    expect(readFileSync(file, 'utf-8')).toContain('"/blog/:slug": RouteMeta & {');
  });
});
