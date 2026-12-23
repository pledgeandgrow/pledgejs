import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { PledgeConfig, PledgePlugin } from 'pledgestack-shared';
import { escapeXml } from 'pledgestack-shared';
import { scanAppDir, resolveRoutes } from 'pledgestack-core';

/**
 * Sitemap generation plugin for PledgeStack.
 *
 * Automatically generates sitemap.xml and robots.txt from the route tree
 * at build time, via the plugin's `buildEnd` hook.
 *
 * Usage in pledge.config.ts:
 * ```typescript
 * import { sitemapPlugin } from 'pledgestack-sitemap';
 *
 * export default defineConfig({
 *   plugins: [sitemapPlugin({
 *     siteUrl: 'https://example.com',
 *     exclude: ['/admin/*'],
 *   })],
 * });
 * ```
 */

export interface SitemapPluginOptions {
  /** Base site URL (e.g. 'https://example.com') */
  siteUrl: string;
  /** Paths to exclude from sitemap (glob patterns) */
  exclude?: string[];
  /** Change frequency of every page. Left out unless set: a made-up one teaches crawlers to ignore it. */
  changefreq?: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never';
  /** Priority of every page, 0.0-1.0. Left out unless set. */
  priority?: number;
  /** Custom route metadata for specific paths */
  routes?: Record<string, SitemapEntry>;
  /**
   * Include each page's last change (default: true): the date of the last git
   * commit that touched its file. Left out when git cannot tell (no
   * repository, a shallow clone), never guessed.
   */
  lastmod?: boolean;
}

export interface SitemapEntry {
  loc: string;
  lastmod?: string;
  changefreq?: string;
  priority?: number;
  alternates?: Array<{ hreflang: string; href: string }>;
  /** Addresses of images on the page. */
  images?: string[];
}

export function sitemapPlugin(options: SitemapPluginOptions): PledgePlugin {
  return {
    name: 'pledgestack-sitemap',

    async buildEnd(config: PledgeConfig) {
      // Scan the route tree the same way the build command does, then emit
      // sitemap.xml and robots.txt straight into the build output directory.
      // This is what actually makes them exist on disk for static exports
      // (output: 'export'), where there's no server to generate them at
      // request time the way `tryServeSeoRoute` does for standalone builds.
      const appDir = join(config.rootDir, config.appDir);
      const files = await scanAppDir(appDir);
      const resolved = resolveRoutes(files, config);

      const pages = resolved.filter((route) => !route.isLayout && !route.isNotFound && route.mode !== 'api');
      const built = await builtPages(join(config.rootDir, config.outDir));
      const listed = new Map<string, string>();
      for (const page of pages) {
        if (!isDynamicRoute(page.pattern)) {
          const html = built.get(page.pattern);
          // A static export has no page where the build wrote no file.
          if (html === undefined && config.output === 'export') continue;
          if (html === undefined || !isNoindex(html)) listed.set(page.pattern, page.filePath);
          continue;
        }
        // The pages generateStaticParams() produced.
        const matches = dynamicMatcher(page.pattern);
        for (const [path, html] of built) if (!listed.has(path) && matches(path) && !isNoindex(html)) listed.set(path, page.filePath);
      }

      const siteUrl = options.siteUrl.replace(/\/$/, '');
      const dates = options.lastmod === false ? () => undefined : await commitDates(config.rootDir);
      const routes: Record<string, Partial<SitemapEntry>> = {};
      for (const [path, file] of listed) routes[path] = { lastmod: await dates(file), ...options.routes?.[path] };
      const finalEntries = routesToSitemapEntries([...listed.keys()], siteUrl, {
        changefreq: options.changefreq,
        priority: options.priority,
        exclude: options.exclude,
        routes,
      }).map(({ lastmod, ...rest }) => (options.lastmod === false || !lastmod ? rest : { ...rest, lastmod }));

      const outDir = join(config.rootDir, config.outDir);
      await mkdir(outDir, { recursive: true });
      await writeFile(join(outDir, 'sitemap.xml'), generateSitemapXML(finalEntries), 'utf-8');
      await writeFile(
        join(outDir, 'robots.txt'),
        generateRobotsTxt({ sitemapUrl: `${siteUrl}/sitemap.xml` }),
        'utf-8',
      );
    },

    transformHtml(html) {
      // Inject sitemap link reference in HTML head
      if (html.includes('<head>') && !html.includes('rel="sitemap"')) {
        return html.replace(
          '<head>',
          `<head><link rel="sitemap" type="application/xml" href="/sitemap.xml">`,
        );
      }
      return html;
    },
  };
}

/** Router patterns mark params as `:name` and catch-alls as `*name` (`[name]` is the file form). */
function isDynamicRoute(pattern: string): boolean {
  return pattern.includes('[') || pattern.split('/').some((s) => s.startsWith(':') || s.startsWith('*'));
}

function dynamicMatcher(pattern: string): (path: string) => boolean {
  const source = pattern
    .split('/')
    .filter(Boolean)
    .map((s) => (s.startsWith('*') ? '(?:/.*)?' : s.startsWith(':') ? '/[^/]+' : `/${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    .join('');
  const re = new RegExp(`^${source}$`);
  return (path) => re.test(path);
}

/** Output folders that hold no pages of their own. */
const NOT_PAGES = new Set(['__pledge__', 'server', 'client', 'report', 'static', 'public', 'node_modules', 'cache', 'ppr-shells']);

/** The HTML pages the build wrote: path → document. */
async function builtPages(outDir: string): Promise<Map<string, string>> {
  const pages = new Map<string, string>();
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.') || (!prefix && NOT_PAGES.has(entry.name))) continue;
      if (entry.isDirectory()) await walk(join(dir, entry.name), `${prefix}/${entry.name}`);
      else if (entry.isFile() && entry.name.endsWith('.html')) {
        const path = `${prefix}/${entry.name.slice(0, -'.html'.length)}`;
        pages.set(path === '/index' ? '/' : path, await readFile(join(dir, entry.name), 'utf-8'));
      }
    }
  };
  await walk(outDir, '');
  return pages;
}

/** Whether a document (or its head) asks search engines not to list it. */
export function isNoindex(html: string): boolean {
  return (html.match(/<meta\b[^>]*>/gi) ?? []).some((tag) => /\bname=["'](?:robots|googlebot)["']/i.test(tag) && /\b(?:noindex|none)\b/i.test(tag));
}

/** The date of the last commit of a file, when the repository has its full history. */
async function commitDates(rootDir: string): Promise<(file: string) => Promise<string | undefined>> {
  const git = async (...args: string[]): Promise<string | undefined> => {
    try {
      return (await promisify(execFile)('git', args, { cwd: rootDir, timeout: 10_000, windowsHide: true })).stdout.trim();
    } catch {
      return undefined;
    }
  };
  // In a shallow clone (most CI checkouts) every file seems changed by the last commit.
  if ((await git('rev-parse', '--is-shallow-repository')) !== 'false') return async () => undefined;
  return async (file) => (await git('log', '-1', '--format=%cs', '--', file)) || undefined;
}

/**
 * Generate sitemap XML from a list of entries.
 */
export function generateSitemapXML(entries: SitemapEntry[]): string {
  const urls = entries.map((entry) => {
    const parts: string[] = [`  <url>`, `    <loc>${escapeXml(entry.loc)}</loc>`];
    if (entry.lastmod) parts.push(`    <lastmod>${escapeXml(String(entry.lastmod))}</lastmod>`);
    if (entry.changefreq) parts.push(`    <changefreq>${escapeXml(String(entry.changefreq))}</changefreq>`);
    if (entry.priority !== undefined) parts.push(`    <priority>${entry.priority.toFixed(1)}</priority>`);
    if (entry.alternates) {
      for (const alt of entry.alternates) {
        parts.push(`    <xhtml:link rel="alternate" hreflang="${escapeXml(alt.hreflang)}" href="${escapeXml(alt.href)}"/>`);
      }
    }
    for (const image of entry.images ?? []) parts.push(`    <image:image><image:loc>${escapeXml(image)}</image:loc></image:image>`);
    parts.push(`  </url>`);
    return parts.join('\n');
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml"${entries.some((e) => e.images?.length) ? '\n        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"' : ''}>
${urls.join('\n')}
</urlset>`;
}

/** The index of a sitemap split over several files. */
export function generateSitemapIndexXML(files: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${files.map((loc) => `  <sitemap><loc>${escapeXml(loc)}</loc></sitemap>`).join('\n')}
</sitemapindex>`;
}

/**
 * Generate sitemap entries from a route list.
 * Filters out API routes, dynamic segments, and excluded patterns.
 */
export function routesToSitemapEntries(
  routes: string[],
  siteUrl: string,
  options?: {
    changefreq?: string;
    priority?: number;
    exclude?: string[];
    routes?: Record<string, Partial<SitemapEntry>>;
  },
): SitemapEntry[] {
  const exclude = options?.exclude ?? [];
  const { changefreq, priority } = options ?? {};

  return routes
    .filter((route) => {
      // Skip API routes
      if (route.startsWith('/api/')) return false;
      // Skip dynamic segments
      // (router patterns use `:name` / `*name`; `[name]` is the file-system form)
      if (route.includes('[') || route.split('/').some((s) => s.startsWith(':') || s.startsWith('*'))) return false;
      // Skip excluded patterns
      for (const pattern of exclude) {
        if (matchGlob(route, pattern)) return false;
      }
      return true;
    })
    .map((route) => {
      const custom = options?.routes?.[route];
      return {
        loc: `${siteUrl}${route === '/' ? '' : route}`,
        changefreq: custom?.changefreq ?? changefreq,
        priority: custom?.priority ?? priority,
        lastmod: custom?.lastmod,
      };
    });
}

function matchGlob(path: string, pattern: string): boolean {
  const regex = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')  // Escape regex special chars
    .replace(/\*/g, '.*')                    // * → .*
    .replace(/\?/g, '.');                     // ? → .
  return new RegExp(`^${regex}$`).test(path);
}

export interface RobotsRule {
  /** Which crawlers; default all (`*`). */
  userAgent?: string | string[];
  allow?: string | string[];
  disallow?: string | string[];
  crawlDelay?: number;
}

/**
 * What crawlers of AI companies may read:
 * - `allow`: the same as every other crawler (the default);
 * - `no-training`: not the ones that collect training data; AI search and
 *   assistants acting for a person still can;
 * - `block`: none of them.
 */
export type AiCrawlerPolicy = 'allow' | 'no-training' | 'block';

/** The names the companies publish for their crawlers. */
export const AI_CRAWLERS = {
  training: ['GPTBot', 'ClaudeBot', 'Google-Extended', 'Applebot-Extended', 'meta-externalagent', 'Amazonbot', 'Bytespider', 'CCBot', 'cohere-training-data-crawler'],
  search: ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot', 'DuckAssistBot'],
  assistants: ['ChatGPT-User', 'Claude-User', 'Perplexity-User', 'meta-externalfetcher', 'MistralAI-User'],
} as const;

/**
 * Generate robots.txt content.
 */
export function generateRobotsTxt(options: {
  sitemapUrl?: string;
  /** More sitemaps than `sitemapUrl`. */
  sitemaps?: string[];
  allow?: string[];
  disallow?: string[];
  crawlDelay?: number;
  /** Groups for named crawlers. One for `*` replaces `allow`, `disallow` and `crawlDelay`. */
  rules?: RobotsRule | RobotsRule[];
  aiCrawlers?: AiCrawlerPolicy;
}): string {
  // A line break in a value would start a rule of its own.
  const value = (text: string): string => text.replace(/[\r\n].*$/s, '').trim();
  const group = (rule: RobotsRule): string => [
    ...[rule.userAgent ?? '*'].flat().map((agent) => `User-agent: ${value(agent)}`),
    ...(rule.disallow === undefined && rule.allow === undefined ? ['Disallow:'] : [rule.disallow ?? []].flat().map((path) => `Disallow: ${value(path)}`)),
    ...[rule.allow ?? []].flat().map((path) => `Allow: ${value(path)}`),
    ...(rule.crawlDelay ? [`Crawl-delay: ${rule.crawlDelay}`] : []),
  ].join('\n');

  const rules = [options.rules ?? []].flat();
  const isGeneral = (rule: RobotsRule) => [rule.userAgent ?? '*'].flat().includes('*');
  const groups = rules.some(isGeneral) ? rules : [{ allow: options.allow, disallow: options.disallow, crawlDelay: options.crawlDelay }, ...rules];
  const named = new Set(rules.flatMap((rule) => [rule.userAgent ?? '*'].flat().map((agent) => agent.toLowerCase())));
  const blocked = options.aiCrawlers === 'block' ? Object.values(AI_CRAWLERS).flat() : options.aiCrawlers === 'no-training' ? [...AI_CRAWLERS.training] : [];
  // A group the app wrote for one of them wins.
  const refused = blocked.filter((agent) => !named.has(agent.toLowerCase()));
  if (refused.length > 0) groups.push({ userAgent: refused, disallow: '/' });

  const sitemaps = [options.sitemapUrl, ...(options.sitemaps ?? [])].filter((url) => url !== undefined);
  return [groups.map(group).join('\n\n'), ...(sitemaps.length > 0 ? ['', ...sitemaps.map((url) => `Sitemap: ${value(url)}`)] : [])].join('\n');
}
