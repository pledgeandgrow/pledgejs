/**
 * Automatic route handlers for robots.txt and sitemap.xml.
 *
 * Intercepts requests for /robots.txt and /sitemap.xml before normal routing.
 * If the user has placed these files in the public/ directory, those are served
 * first. Otherwise, they are generated dynamically from the sitemap package
 * using the route tree and config.
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PledgeConfig, PledgeResponse } from 'pledgestack-shared';
import { trySafePath } from 'pledgestack-shared';
import { absoluteUrl, resolveRouteHead, routePath, type ResolvedRoute } from 'pledgestack-shared';
import { getLayoutChain, mergeMetadata, type RouteTree, type RouteTreeNode } from 'pledgestack-core';
import { htmlToMarkdown } from './html-markdown';
import { generateRobotsTxt, generateSitemapIndexXML, generateSitemapXML, type AiCrawlerPolicy, type RobotsRule, type SitemapEntry } from 'pledgestack-sitemap';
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
  /** The HTML of a page as a visitor who is not signed in gets it; null when they get none. */
  page?: (path: string) => Promise<string | null>;
  /** Loads `app/robots.ts`, `app/sitemap.ts` and `app/feed.ts`; null when there is none. */
  loadModule?: (name: 'robots' | 'sitemap' | 'feed') => Promise<Record<string, unknown> | null>;
}

/** What `app/robots.ts` returns. A string is sent as it is. */
export interface RobotsFile {
  rules?: RobotsRule | RobotsRule[];
  /** Extra sitemaps; the site's own is always named. */
  sitemaps?: string[];
  /** What AI crawlers may do, in place of `aiCrawlers` in the config. */
  aiCrawlers?: AiCrawlerPolicy;
}

/** One page in `app/sitemap.ts`. */
export interface SitemapFileEntry {
  /** A path of this site, or an absolute address. */
  url: string;
  lastModified?: string | Date;
  changeFrequency?: string;
  priority?: number;
  /** The page in other languages: `{ fr: '/fr/a' }`. */
  languages?: Record<string, string>;
  images?: string[];
}

/** The default export of an app module, called when it is a function. */
async function moduleValue(ctx: SeoContext, config: PledgeConfig, name: 'robots' | 'sitemap' | 'feed'): Promise<{ value: unknown; module: Record<string, unknown> } | null> {
  const load = ctx.loadModule ?? (async () => {
    const file = join(config.rootDir, config.appDir, `${name}.ts`);
    return existsSync(file) ? ((await import(pathToFileURL(file).href)) as Record<string, unknown>) : null;
  });
  const module = await load(name);
  if (!module || module.default === undefined) return null;
  return { module, value: typeof module.default === 'function' ? await (module.default as () => unknown)() : module.default };
}

/** The answer when an app module fails: crawlers keep what they know and come back. */
function moduleFailed(name: string, err: unknown): PledgeResponse {
  console.error(`[pledgestack] app/${name}.ts failed:`, err);
  return { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '300' }, body: 'Temporarily unavailable' };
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
async function sitemapPages(tree: RouteTree | null, ctx: SeoContext): Promise<Array<{ path: string; lastmod?: string; title?: string; description?: string }>> {
  type Known = { robots?: string; lastModified?: string; title?: string; description?: string };
  const head = async (route: ResolvedRoute, params: Record<string, string>): Promise<Known> => {
    if (!tree || !ctx.modules) return {};
    const layouts = getLayoutChain({ pathname: route.pattern, params, route }, tree).map((l) => ctx.modules?.get(l.filePath));
    return (await resolveRouteHead(ctx.modules.get(route.filePath), layouts, params, mergeMetadata).catch(() => ({ metadata: {} as Known }))).metadata;
  };
  const probe = ctx.probe ?? (async (path: string) => path);
  const about = (m: Awaited<ReturnType<typeof head>>) => ({ lastmod: m.lastModified, title: m.title, description: m.description });
  const listed = (robots: string | undefined) => !/\b(?:noindex|none)\b/i.test(robots ?? '');

  const pages = await inBatches(collectPages(tree), async (route) => {
    if (!isDynamicPattern(route.pattern)) {
      const path = await probe(route.pattern).catch(() => null);
      if (path === null) return [];
      const metadata = await head(route, {});
      return listed(metadata.robots) ? [{ path, ...about(metadata) }] : [];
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
    return (await inBatches(all, async (p) => {
      const metadata = await head(route, p);
      return listed(metadata.robots) ? [{ path: routePath(route.pattern, p), ...about(metadata) }] : [];
    })).flat();
  });
  return pages.flat();
}

/**
 * The pages found in the route tree, with those of `app/sitemap.ts` on top:
 * the same address there replaces the found one. `export const only = true`
 * in that file lists its entries alone.
 */
async function sitemapEntries(config: PledgeConfig, tree: RouteTree | null, ctx: SeoContext, baseUrl: string): Promise<SitemapEntry[]> {
  const own = await moduleValue(ctx, config, 'sitemap');
  if (own && !Array.isArray(own.value)) throw new TypeError('the default export of app/sitemap.ts must return an array of { url, lastModified? }');
  const byAddress = new Map<string, SitemapEntry>();
  const add = (entry: SitemapEntry) => byAddress.set(entry.loc, { ...byAddress.get(entry.loc), ...entry });
  if (own?.module.only !== true) {
    const slash = (path: string) => (config.trailingSlash === true && path !== '/' ? `${path}/` : path);
    for (const { path, lastmod } of await sitemapPages(tree, ctx)) add({ loc: `${baseUrl}${path === '/' ? '' : slash(path)}`, ...(lastmod ? { lastmod } : {}) });
  }
  for (const item of (own?.value ?? []) as SitemapFileEntry[]) {
    if (typeof item?.url !== 'string') throw new TypeError('an entry of app/sitemap.ts has no url');
    const date = item.lastModified === undefined ? undefined : new Date(item.lastModified);
    if (date && Number.isNaN(date.getTime())) throw new TypeError(`app/sitemap.ts: lastModified of ${item.url} is not a date: ${String(item.lastModified)}`);
    add({
      loc: item.url === '/' ? baseUrl : absoluteUrl(item.url, baseUrl),
      ...(date ? { lastmod: typeof item.lastModified === 'string' ? item.lastModified : date.toISOString() } : {}),
      ...(item.changeFrequency ? { changefreq: item.changeFrequency } : {}),
      ...(item.priority !== undefined ? { priority: item.priority } : {}),
      ...(item.languages ? { alternates: Object.entries(item.languages).map(([hreflang, href]) => ({ hreflang, href: absoluteUrl(href, baseUrl) })) } : {}),
      ...(item.images ? { images: item.images.map((url) => absoluteUrl(url, baseUrl)) } : {}),
    });
  }
  return [...byAddress.values()];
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

    // Generate from app/robots.ts, or with the defaults
    const baseUrl = siteBase(config, ctx.isDev);
    let own: string | RobotsFile | undefined;
    try {
      own = (await moduleValue(ctx, config, 'robots'))?.value as string | RobotsFile | undefined;
    } catch (err) {
      return moduleFailed('robots', err);
    }
    const body = typeof own === 'string' ? own : generateRobotsTxt({
      ...(baseUrl ? { sitemapUrl: `${baseUrl}/sitemap.xml` } : {}),
      sitemaps: own?.sitemaps?.map((url) => absoluteUrl(url, baseUrl ?? undefined)),
      rules: own?.rules,
      disallow: ['/api/'],
      aiCrawlers: own?.aiCrawlers ?? config.aiCrawlers,
    });
    return { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body };
  }

  // sitemap.xml, and its parts (sitemap-1.xml, …) on a site with more pages than one file may list
  const part = /^\/sitemap(?:-([1-9]\d{0,4}))?\.xml$/.exec(pathname);
  if (part) {
    const xml = (body: string): PledgeResponse => ({ status: 200, headers: { 'Content-Type': 'application/xml; charset=utf-8' }, body });
    const staticContent = await tryReadPublicFile(config, pathname.slice(1));
    if (staticContent !== null) return xml(staticContent);

    const baseUrl = siteBase(config, ctx.isDev);
    if (!baseUrl) return part[1] ? null : noSiteUrl();
    let entries: SitemapEntry[];
    try {
      entries = await sitemapEntries(config, tree, ctx, baseUrl);
    } catch (err) {
      return moduleFailed('sitemap', err);
    }
    const parts = Math.ceil(entries.length / MAX_SITEMAP_URLS);
    if (!part[1]) {
      return xml(parts <= 1 ? generateSitemapXML(entries) : generateSitemapIndexXML(Array.from({ length: parts }, (_, i) => `${baseUrl}/sitemap-${i + 1}.xml`)));
    }
    const n = Number(part[1]);
    if (parts <= 1 || n > parts) return null;
    return xml(generateSitemapXML(entries.slice((n - 1) * MAX_SITEMAP_URLS, n * MAX_SITEMAP_URLS)));
  }

  // RSS feed (rss.xml) — generated from feed.ts or feed/ directory if present
  if (pathname === '/rss.xml' || pathname === '/feed.xml' || pathname === '/feed.json' || pathname === '/atom.xml') {
    // Check public/ for static feed first
    const filename = pathname.slice(1);
    const staticContent = await tryReadPublicFile(config, filename);
    if (staticContent !== null) {
      const contentType = pathname.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : pathname === '/atom.xml' ? 'application/atom+xml; charset=utf-8' : 'application/rss+xml; charset=utf-8';
      return { status: 200, headers: { 'Content-Type': contentType }, body: staticContent };
    }

    // Try to load feed items from the app's feed module
    const baseUrl = siteBase(config, ctx.isDev);
    if (!baseUrl) return noSiteUrl();
    let items: FeedItem[] = [];
    try {
      items = ((await moduleValue(ctx, config, 'feed'))?.value ?? []) as FeedItem[];
      if (!Array.isArray(items)) throw new TypeError('the default export of app/feed.ts must return an array of items');
    } catch (err) {
      // An empty feed would make readers forget the items they know.
      return moduleFailed('feed', err);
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
      items: items.map((item) => ({
        ...item,
        link: absoluteUrl(item.link, baseUrl),
        ...(item.enclosure ? { enclosure: { ...item.enclosure, url: absoluteUrl(item.enclosure.url, baseUrl) } } : {}),
      })),
    };

    const [type, generate] = pathname === '/feed.json'
      ? ['application/json', generateJSONFeed] as const
      : pathname === '/atom.xml' ? ['application/atom+xml', generateAtomFeed] as const : ['application/rss+xml', generateRSSFeed] as const;
    try {
      return { status: 200, headers: { 'Content-Type': `${type}; charset=utf-8` }, body: generate(feedOpts) };
    } catch (err) {
      return moduleFailed('feed', err);
    }
  }

  if (config.llms) return llmsRoute(pathname, config, tree, ctx);

  return null;
}

/** Longest list in `llms.txt`: it is meant to fit in one reading. */
const MAX_LLMS_PAGES = 1000;

/** `/llms.txt`, and every public page as Markdown at its address plus `.md` (`llms` in the config). */
async function llmsRoute(pathname: string, config: PledgeConfig, tree: RouteTree | null, ctx: SeoContext): Promise<PledgeResponse | null> {
  const markdown = (type: string, body: string): PledgeResponse => ({ status: 200, headers: { 'Content-Type': `${type}; charset=utf-8` }, body });
  if (pathname === '/llms.txt') {
    const staticContent = await tryReadPublicFile(config, 'llms.txt');
    if (staticContent !== null) return markdown('text/plain', staticContent);
    const baseUrl = siteBase(config, ctx.isDev);
    if (!baseUrl) return noSiteUrl();
    const site = await siteHead(tree, ctx);
    const own = typeof config.llms === 'object' ? config.llms : {};
    const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
    const pages = (await sitemapPages(tree, ctx)).slice(0, MAX_LLMS_PAGES);
    return markdown('text/plain', [
      `# ${oneLine(own.title ?? site.title ?? new URL(baseUrl).host)}`,
      ...(own.description ?? site.description ? [`> ${oneLine(own.description ?? site.description ?? '')}`] : []),
      ...(own.details ? [own.details.trim()] : []),
      ['## Pages', '', ...pages.map(({ path, title, description }) =>
        `- [${oneLine(title ?? path).replace(/[[\]]/g, '\\$&')}](${baseUrl}${path === '/' ? '/index' : path}.md)${description ? `: ${oneLine(description)}` : ''}`)].join('\n'),
    ].join('\n\n') + '\n');
  }
  if (!pathname.endsWith('.md') || !ctx.page) return null;
  const path = pathname === '/index.md' ? '/' : pathname.slice(0, -'.md'.length);
  const html = await ctx.page(path).catch(() => null);
  return html === null ? null : markdown('text/markdown', htmlToMarkdown(html, siteBase(config, ctx.isDev) ?? undefined));
}
