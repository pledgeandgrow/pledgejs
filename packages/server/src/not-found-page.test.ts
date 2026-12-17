/**
 * An unmatched URL renders app/not-found.tsx even when it sits next to the
 * root page and layout (the create-pledge-app layout). The resolver attaches
 * such a file to those routes instead of giving it a route of its own, and
 * the 404 path used to look only for the latter, answering plain text.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig, ResolvedRoute } from 'pledgestack-shared';
import { createRequestHandler } from './handler';
import { closestNotFoundOwner } from './not-found-owner';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const LAYOUT = 'export default function Layout({ children }) { return children; }';
const PAGE = 'export default function Page() { return "home page"; }';

function makeApp(files: Record<string, string>): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-404-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const [rel, src] of Object.entries(files)) {
    const tsx = join(root, 'app', rel);
    const js = join(root, '.pledge', 'server', rel.replace(/\.tsx$/, '.js'));
    mkdirSync(join(tsx, '..'), { recursive: true });
    mkdirSync(join(js, '..'), { recursive: true });
    writeFileSync(tsx, src);
    writeFileSync(js, src);
  }
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
    rsc: false, tailwind: false, output: 'standalone', rateLimit: false,
  } as unknown as PledgeConfig;
}

function get(path: string) {
  return {
    url: new URL(`http://localhost:3000${path}`),
    method: 'GET',
    headers: { host: 'localhost:3000', accept: 'text/html' },
    body: null,
  };
}

describe('not-found.tsx beside the root page and layout', () => {
  it('an unknown URL answers 404 with the not-found page, not plain text', async () => {
    const config = makeApp({
      'layout.tsx': LAYOUT,
      'page.tsx': PAGE,
      'not-found.tsx': 'export default function NotFound() { return "custom missing page"; }',
    });
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(get('/does-not-exist'));
    expect(res.status).toBe(404);
    expect(res.headers['Content-Type']).toMatch(/text\/html/);
    expect(String(res.body)).toContain('custom missing page');
  });

  it('a nested not-found.tsx wins for URLs under its directory', async () => {
    const config = makeApp({
      'layout.tsx': LAYOUT,
      'page.tsx': PAGE,
      'not-found.tsx': 'export default function NotFound() { return "root missing"; }',
      'blog/page.tsx': PAGE,
      'blog/not-found.tsx': 'export default function NotFound() { return "blog missing"; }',
    });
    const { handler } = createRequestHandler({ config, isDev: false });
    expect(String((await handler(get('/blog/nope/deeper'))).body)).toContain('blog missing');
    expect(String((await handler(get('/elsewhere'))).body)).toContain('root missing');
  });

  it('closestNotFoundOwner picks the deepest covering route, the layout over its page', () => {
    const r = (pattern: string, isLayout: boolean, nf?: string) =>
      ({ pattern, isLayout, notFoundFilePath: nf, filePath: `${pattern}:${isLayout}` }) as unknown as ResolvedRoute;
    const routes = [
      r('/', false, 'app/not-found.tsx'),
      r('/', true, 'app/not-found.tsx'),
      r('/blog/:slug', false, 'app/blog/[slug]/not-found.tsx'),
      r('/docs', false),
    ];
    expect(closestNotFoundOwner(routes, '/x')).toBe(routes[1]);
    expect(closestNotFoundOwner(routes, '/blog/a/b')).toBe(routes[2]);
    expect(closestNotFoundOwner(routes, '/docs/missing')).toBe(routes[1]);
    expect(closestNotFoundOwner([routes[3]], '/docs/missing')).toBeUndefined();
  });
});
