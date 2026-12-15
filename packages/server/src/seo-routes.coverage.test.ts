import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import type { RouteTree, RouteTreeNode } from 'pledgestack-core';
import { tryServeSeoRoute } from './seo-routes';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function app(extra: Partial<PledgeConfig> = {}): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-seo-'));
  dirs.push(root);
  mkdirSync(join(root, 'app'), { recursive: true });
  return { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', ...extra } as unknown as PledgeConfig;
}

function node(pattern: string, mode?: string, children: RouteTreeNode[] = [], slots?: Record<string, RouteTreeNode>): RouteTreeNode {
  return {
    pattern,
    segment: pattern.split('/').pop() ?? '',
    children,
    layouts: [],
    ...(mode ? { route: { pattern, mode } as never } : {}),
    ...(slots ? { slots } : {}),
  };
}

describe('tryServeSeoRoute', () => {
  it('returns null for unrelated paths', async () => {
    expect(await tryServeSeoRoute('/about', app(), null)).toBeNull();
  });

  it('generates robots.txt with the site url and /api/ disallowed', async () => {
    const res = await tryServeSeoRoute('/robots.txt', app({ siteUrl: 'https://shop.example' } as never), null);
    expect(res?.status).toBe(200);
    expect(res?.headers['Content-Type']).toBe('text/plain; charset=utf-8');
    expect(res?.body).toContain('Disallow: /api/');
    expect(res?.body).toContain('Sitemap: https://shop.example/sitemap.xml');
  });

  it('falls back to localhost:3000 when no siteUrl is configured', async () => {
    const res = await tryServeSeoRoute('/robots.txt', app(), null);
    expect(res?.body).toContain('http://localhost:3000/sitemap.xml');
  });

  it('serves public/robots.txt and public/sitemap.xml verbatim when present', async () => {
    const config = app();
    mkdirSync(join(config.rootDir, 'public'));
    writeFileSync(join(config.rootDir, 'public', 'robots.txt'), 'User-agent: *\nDisallow: /secret\n');
    writeFileSync(join(config.rootDir, 'public', 'sitemap.xml'), '<urlset>custom</urlset>');
    expect((await tryServeSeoRoute('/robots.txt', config, null))?.body).toBe('User-agent: *\nDisallow: /secret\n');
    const sm = await tryServeSeoRoute('/sitemap.xml', config, null);
    expect(sm?.body).toBe('<urlset>custom</urlset>');
    expect(sm?.headers['Content-Type']).toBe('application/xml; charset=utf-8');
  });

  it('lists only static, non-api routes (including parallel slots) in the sitemap', async () => {
    const tree: RouteTree = {
      root: node('/', 'page', [
        node('/about', 'page'),
        node('/blog/:slug', 'page'),
        node('/docs/*rest', 'page'),
        node('/shop/[id]', 'page'),
        node('/api/users', 'api'),
        node('/group', undefined, [node('/group/team', 'page')]),
      ], { modal: node('/@modal/login', 'page') }),
    };
    const res = await tryServeSeoRoute('/sitemap.xml', app({ siteUrl: 'https://s.example' } as never), tree);
    const xml = String(res?.body);
    expect(xml).toContain('<loc>https://s.example/about</loc>');
    expect(xml).toContain('https://s.example/group/team');
    expect(xml).toContain('https://s.example/@modal/login');
    expect(xml).not.toContain('/blog/');
    expect(xml).not.toContain('/docs/');
    expect(xml).not.toContain('/shop/');
    expect(xml).not.toContain('/api/users');
  });

  it('generates an empty sitemap with no route tree', async () => {
    const res = await tryServeSeoRoute('/sitemap.xml', app(), null);
    expect(res?.status).toBe(200);
    expect(String(res?.body)).toContain('<urlset');
    expect(String(res?.body)).not.toContain('<loc>');
  });

  it('serves static feeds from public/ with the right content type', async () => {
    const config = app();
    mkdirSync(join(config.rootDir, 'public'));
    writeFileSync(join(config.rootDir, 'public', 'feed.json'), '{"version":"x"}');
    writeFileSync(join(config.rootDir, 'public', 'rss.xml'), '<rss/>');
    const json = await tryServeSeoRoute('/feed.json', config, null);
    expect(json?.headers['Content-Type']).toBe('application/json; charset=utf-8');
    expect(json?.body).toBe('{"version":"x"}');
    const rss = await tryServeSeoRoute('/rss.xml', config, null);
    expect(rss?.headers['Content-Type']).toBe('application/rss+xml; charset=utf-8');
    expect(rss?.body).toBe('<rss/>');
  });

  it('generates RSS, Atom and JSON feeds (empty without a feed module)', async () => {
    const config = app({ siteUrl: 'https://f.example' } as never);
    const rss = await tryServeSeoRoute('/rss.xml', config, null);
    expect(rss?.headers['Content-Type']).toBe('application/rss+xml; charset=utf-8');
    expect(String(rss?.body)).toContain('<rss');
    const feed = await tryServeSeoRoute('/feed.xml', config, null);
    expect(String(feed?.body)).toContain('https://f.example');
    const atom = await tryServeSeoRoute('/atom.xml', config, null);
    expect(atom?.headers['Content-Type']).toBe('application/atom+xml; charset=utf-8');
    expect(String(atom?.body)).toContain('<feed');
    const json = await tryServeSeoRoute('/feed.json', config, null);
    expect(json?.headers['Content-Type']).toBe('application/json; charset=utf-8');
    expect(JSON.parse(String(json?.body)).items).toEqual([]);
  });

  it('loads items from app/feed.ts when present', async () => {
    const config = app({ siteUrl: 'https://f.example' } as never);
    writeFileSync(
      join(config.rootDir, 'app', 'feed.ts'),
      "export default async function feed() { return [{ title: 'Hello post', link: 'https://f.example/hello', description: 'd', pubDate: new Date('2026-01-01T00:00:00Z'), id: 'https://f.example/hello' }]; }\n",
    );
    const json = await tryServeSeoRoute('/feed.json', config, null);
    expect(String(json?.body)).toContain('Hello post');
  });
});
