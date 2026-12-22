/**
 * Automatic route handlers for robots.txt and sitemap.xml.
 *
 * Intercepts requests for /robots.txt and /sitemap.xml before normal routing.
 * If the user has placed these files in the public/ directory, those are served
 * first. Otherwise, they are generated dynamically from the sitemap package
 * using the route tree and config.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PledgeConfig, PledgeResponse } from 'pledgestack-shared';
import { trySafePath } from 'pledgestack-shared';
import { absoluteUrl, resolveRouteHead, routePath, type ResolvedRoute } from 'pledgestack-shared';
import { getLayoutChain, mergeMetadata, type RouteTree, type RouteTreeNode } from 'pledgestack-core';
import { generateRobotsTxt, generateSitemapXML } from 'pledgestack-sitemap';
import { generateRSSFeed, generateAtomFeed, generateJSONFeed, type FeedItem } from 'pledgestack-rss';

/**
 * Checks if a file exists in the public directory.
 */
async function tryReadPublicFile(config: PledgeConfig, filename: string): Promise<string | null> {
  const publicDir = join(config.rootDir, config.publicDir ?? 'public');
  // ROADMAP goal 37: contained in public/ or not read at all.
  const filePath = trySafePath(publicDir, filename);
  if (!filePath) return null;
  try {
    const content = await readFile(filePath, 'utf-8');
    return content;
  } catch {
    return null;
  }
}

/** Router patterns mark params as `:name` and catch-alls as `*name` (`[name]` is the file form). */
function isDynamicPattern(pattern: string): boolean {
  return pattern.includes('[') || pattern.split('/').some((s) => s.startsWith(':') || s.startsWith('*'));
}

/** What the request handler adds: without it only the route tree is known. */
export interface SeoContext {
  isDev?: boolean;
  /** Loaded page and layout modules, by file. */
  modules?: ReadonlyMap<string, unknown>;
  /**
   * The address a visitor who is not signed in ends up at when asking for
   * `path`, or null when the page refuses them, fails, or is `noindex`.
   */
  probe?: (path: string) => Promise<string | null>;
}

/** Crawlers come back often; an hour keeps them from being work each time. */
const SEO_CACHE = 'public, max-age=3600';

/** Search engines read at most this many addresses from one sitemap. */
const MAX_SITEMAP_URLS = 50_000;
const PROBE_CONCURRENCY = 8;

let warnedNoSiteUrl = false;

/** The public address of the site. In production it is never guessed: localhost in a sitemap is worse than no sitemap. */
function siteBase(config: PledgeConfig, isDev: boolean | undefined): string | null {
  if (config.siteUrl) return config.siteUrl.replace(/\/+$/, '');
  if (isDev) return 'http://localhost:3000';
  if (!warnedNoSiteUrl) {
    warnedNoSiteUrl = true;
    console.warn('[pledgestack] siteUrl is not set in pledge.config.ts: robots.txt names no sitemap, and the sitemap and feeds answer 404.');
  }
  return null;
}

function noSiteUrl(): PledgeResponse {
  return { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, body: 'Not available: this site has no siteUrl configured.' };
}

/** Page routes of the tree, parallel slots included. */
function collectPages(tree: RouteTree | null): ResolvedRoute[] {
  if (!tree) return [];
  const routes: ResolvedRoute[] = [];
  function walk(node: RouteTreeNode) {
    if (node.route && node.route.mode !== 'api') routes.push(node.route);
    for (const child of node.children) walk(child);
    for (const slot of Object.values(node.slots ?? {})) walk(slot);
  }
  walk(tree.root);
  return routes;
}

async function inBatches<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += PROBE_CONCURRENCY) out.push(...(await Promise.all(items.slice(i, i + PROBE_CONCURRENCY).map(run))));
  return out;
}

/**
 * The public pages: static routes, and the ones `generateStaticParams()`
 * lists for dynamic routes. Each static page, and the first page of each
 * dynamic route, is asked for as a visitor who is not signed in would, so
 * pages behind a login never appear; `noindex` pages are left out.
 */
async function sitemapPages(tree: RouteTree | null, ctx: SeoContext): Promise<Array<{ path: string; lastmod?: string }>> {
  const head = async (route: ResolvedRoute, params: Record<string, string>) => {
    if (!tree || !ctx.modules) return {};
    const layouts = getLayoutChain({ pathname: route.pattern, params, route }, tree).map((l) => ctx.modules?.get(l.filePath));
    return (await resolveRouteHead(ctx.modules.get(route.filePath), layouts, params, mergeMetadata).catch(() => ({ metadata: {} as { robots?: string; lastModified?: string } }))).metadata;
  };
  const probe = ctx.probe ?? (async (path: string) => path);
  const listed = (robots: string | undefined) => !/\b(?:noindex|none)\b/i.test(robots ?? '');

  const pages = await inBatches(collectPages(tree), async (route) => {
    if (!isDynamicPattern(route.pattern)) {
      const path = await probe(route.pattern).catch(() => null);
      if (path === null) return [];
      const metadata = await head(route, {});
      return listed(metadata.robots) ? [{ path, lastmod: metadata.lastModified }] : [];
    }
    const generate = (ctx.modules?.get(route.filePath) as { generateStaticParams?: () => Promise<Array<Record<string, string>>> } | undefined)?.generateStaticParams;
    if (!generate) return [];
    const all = await Promise.resolve(generate()).catch((err: unknown) => {
      console.warn(`[pledgestack] sitemap: generateStaticParams of ${route.pattern} failed:`, err);
      return [];
    });
    if (!Array.isArray(all) || all.length === 0) return [];
    // One page may be refused for its own reasons (`noindex`); two mean the route is.
    const tried = await Promise.all(all.slice(0, 2).map((p) => probe(routePath(route.pattern, p)).catch(() => null)));
    if (tried.every((path) => path === null)) return [];
    const params = all.slice(0, MAX_SITEMAP_URLS);
    return (await inBatches(params, async (p) => {
      const metadata = await head(route, p);
      return listed(metadata.robots) ? [{ path: routePath(route.pattern, p), lastmod: metadata.lastModified }] : [];
    })).flat();
  });
  return pages.flat().slice(0, MAX_SITEMAP_URLS);
}

/** Title and description of the root layout, for feeds without their own. */
async function siteHead(tree: RouteTree | null, ctx: SeoContext): Promise<{ title?: string; description?: string }> {
  const root = tree?.root.layouts[0];
  if (!root || !ctx.modules) return {};
  const { metadata } = await resolveRouteHead(undefined, [ctx.modules.get(root.filePath)], {}).catch(() => ({ metadata: {} as { title?: string; description?: string } }));
  return metadata;
}

/**
 * Attempts to serve robots.txt, sitemap.xml or a feed for a request.
 * Returns a PledgeResponse if the request was handled, or null if not.
 */
export async function tryServeSeoRoute(
  pathname: string,
  config: PledgeConfig,
  tree: RouteTree | null,
  ctx: SeoContext = {},
): Promise<PledgeResponse | null> {
  const answer = await seoRoute(pathname, config, tree, ctx);
  if (!answer || answer.headers['Cache-Control']) return answer;
  return { ...answer, headers: { ...answer.headers, 'Cache-Control': ctx.isDev ? 'no-store' : SEO_CACHE } };
}

async function seoRoute(
  pathname: string,
  config: PledgeConfig,
  tree: RouteTree | null,
  ctx: SeoContext,
): Promise<PledgeResponse | null> {
  // robots.txt
  if (pathname === '/robots.txt') {
    // Check public/robots.txt first
    const staticContent = await tryReadPublicFile(config, 'robots.txt');
    if (staticContent !== null) {
      return {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body: staticContent,
      };
    }

    // Generate dynamically
    const baseUrl = siteBase(config, ctx.isDev);
    const robotsContent = generateRobotsTxt({
      ...(baseUrl ? { sitemapUrl: `${baseUrl}/sitemap.xml` } : {}),
      disallow: ['/api/'],
    });

    return {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: robotsContent,
    };
  }

  // sitemap.xml
  if (pathname === '/sitemap.xml') {
    // Check public/sitemap.xml first
    const staticContent = await tryReadPublicFile(config, 'sitemap.xml');
    if (staticContent !== null) {
      return {
        status: 200,
        headers: { 'Content-Type': 'application/xml; charset=utf-8' },
        body: staticContent,
      };
    }

    // Generate dynamically from route tree
    const baseUrl = siteBase(config, ctx.isDev);
    if (!baseUrl) return noSiteUrl();
    const pages = await sitemapPages(tree, ctx);
    const slash = (path: string) => (config.trailingSlash === true && path !== '/' ? `${path}/` : path);
    const entries = pages.map(({ path, lastmod }) => ({
      loc: `${baseUrl}${path === '/' ? '' : slash(path)}`,
      changefreq: 'weekly',
      priority: 0.7,
      ...(lastmod ? { lastmod } : {}),
    }));
    const sitemapContent = generateSitemapXML(entries);

    return {
      status: 200,
      headers: { 'Content-Type': 'application/xml; charset=utf-8' },
      body: sitemapContent,
    };
  }

  // RSS feed (rss.xml) — generated from feed.ts or feed/ directory if present
  if (pathname === '/rss.xml' || pathname === '/feed.xml' || pathname === '/feed.json' || pathname === '/atom.xml') {
    // Check public/ for static feed first
    const filename = pathname.slice(1);
    const staticContent = await tryReadPublicFile(config, filename);
    if (staticContent !== null) {
      const contentType = pathname.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : 'application/rss+xml; charset=utf-8';
      return { status: 200, headers: { 'Content-Type': contentType }, body: staticContent };
    }

    // Try to load feed items from the app's feed module
    const baseUrl = siteBase(config, ctx.isDev);
    if (!baseUrl) return noSiteUrl();
    let items: FeedItem[] = [];
    try {
      const feedPath = join(config.rootDir, config.appDir, 'feed.ts');
      const { existsSync } = await import('node:fs');
      if (existsSync(feedPath)) {
        const mod = await import(pathToFileURL(feedPath).href);
        if (mod?.default) {
          items = await mod.default();
        }
      }
    } catch (err) {
      console.error('[pledgestack] app/feed.ts failed; the feed is empty:', err);
    }

    const site = await siteHead(tree, ctx);
    const title = config.feed?.title ?? site.title ?? new URL(baseUrl).host;
    // The feed changed when its newest item did, not when it was asked for.
    const newest = Math.max(...items.map((i) => (i.pubDate ? new Date(i.pubDate).getTime() : NaN)).filter(Number.isFinite));
    const feedOpts = {
      title,
      description: config.feed?.description ?? site.description ?? title,
      author: config.feed?.author,
      language: config.feed?.language,
      link: baseUrl,
      feedUrl: `${baseUrl}${pathname}`,
      ...(Number.isFinite(newest) ? { lastBuildDate: new Date(newest) } : {}),
      items: items.map((item) => ({ ...item, link: absoluteUrl(item.link, baseUrl) })),
    };

    if (pathname === '/feed.json') {
      return {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: generateJSONFeed(feedOpts),
      };
    }
    if (pathname === '/atom.xml') {
      return {
        status: 200,
        headers: { 'Content-Type': 'application/atom+xml; charset=utf-8' },
        body: generateAtomFeed(feedOpts),
      };
    }
    return {
      status: 200,
      headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' },
      body: generateRSSFeed(feedOpts),
    };
  }

  return null;
}
