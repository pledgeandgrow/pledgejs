/**
 * Per-route client assets from pledgepack's manifest v3 (CONTRACT-V3 §5,
 * ROADMAP-2 goals 101, 104, 107, 108).
 *
 * At build time bundler-pledgepack writes `<outDir>/__pledge__/route-assets.json`
 * (page file → scripts, modulepreloads and styles, each with its SRI hash).
 * At request time `injectRouteAssets` replaces the renderers' generic
 * `/__pledge__/client.js` tag with exactly the files that page loads — or, for
 * a page with no client entries, removes every framework script so the page
 * ships no JS. `readClientChunk` (route-assets-fs.ts) serves `<outDir>/client/*` (only files
 * the manifest lists), preferring the `.br`/`.gz` siblings pledgepack writes.
 */


export interface AssetRef {
  url: string;
  integrity: string;
}
export interface PageAssets {
  path: string;
  hydration: 'full' | 'islands' | 'none';
  scripts: AssetRef[];
  preload: AssetRef[];
  styles: AssetRef[];
  js: { raw: number; gzip: number; brotli: number };
}
export interface RouteAssets {
  version: 1;
  pages: Record<string, PageAssets>;
  integrity: Record<string, string>;
}

export const CLIENT_CHUNK_PREFIX = '/__pledge__/client/';
const SRI_RE = /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/;
const URL_RE = /^\/__pledge__\/client\/[A-Za-z0-9._@/-]+$/;

function validRef(r: unknown): r is AssetRef {
  const x = r as AssetRef;
  return !!x && typeof x.url === 'string' && URL_RE.test(x.url) && !x.url.includes('..') && typeof x.integrity === 'string' && SRI_RE.test(x.integrity);
}

/** Validates a parsed route-assets document; throws on anything unexpected (fail closed). */
export function parseRouteAssets(raw: unknown): RouteAssets {
  const r = raw as RouteAssets;
  if (!r || r.version !== 1 || typeof r.pages !== 'object' || r.pages === null || typeof r.integrity !== 'object' || r.integrity === null) {
    throw new Error('route-assets.json: unsupported or malformed document');
  }
  for (const [url, sri] of Object.entries(r.integrity)) {
    if (!URL_RE.test(url) || url.includes('..') || typeof sri !== 'string' || !SRI_RE.test(sri)) throw new Error(`route-assets.json: bad integrity entry for ${url.slice(0, 80)}`);
  }
  for (const [file, p] of Object.entries(r.pages)) {
    for (const k of ['scripts', 'preload', 'styles'] as const) {
      if (!Array.isArray(p?.[k]) || !p[k].every(validRef)) throw new Error(`route-assets.json: bad ${k} for ${file.slice(0, 80)}`);
      for (const ref of p[k]) if (r.integrity[ref.url] !== ref.integrity) throw new Error(`route-assets.json: ${ref.url} integrity mismatch`);
    }
  }
  return r;
}

/** The assets for a page module (absolute path), or null when the page is not in the table. */
export function pageAssetsFor(assets: RouteAssets, rootDir: string, pageFilePath: string): PageAssets | null {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const root = norm(rootDir);
  const file = norm(pageFilePath);
  const caseFold = /^[A-Za-z]:/.test(root);
  const starts = caseFold ? file.toLowerCase().startsWith(root.toLowerCase() + '/') : file.startsWith(root + '/');
  if (!starts) return null;
  return assets.pages[file.slice(root.length + 1)] ?? null;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The tags for one page: styles, then modulepreloads (dependencies first), then entry scripts. */
export function routeAssetTags(page: PageAssets): string {
  const out: string[] = [];
  for (const s of page.styles) out.push(`<link rel="stylesheet" href="${esc(s.url)}" integrity="${esc(s.integrity)}" crossorigin="anonymous" />`);
  for (const p of page.preload) out.push(`<link rel="modulepreload" href="${esc(p.url)}" integrity="${esc(p.integrity)}" crossorigin="anonymous" />`);
  for (const s of page.scripts) out.push(`<script type="module" src="${esc(s.url)}" integrity="${esc(s.integrity)}" crossorigin="anonymous"></script>`);
  return out.join('\n  ');
}

const CLIENT_TAG_RE = /<script\b[^>]*\bsrc="\/__pledge__\/client(?:\.[0-9a-f]+)?\.js"[^>]*><\/script>/i;
const FRAMEWORK_DATA_RE = /<script>window\.__PLEDGE_(?:ROUTE|ENV|DEHYDRATED)__=[^<]*<\/script>/gi;
const PLEDGE_MANIFEST_RE = /<script id="__pledge_manifest__" type="application\/json">[^<]*<\/script>/gi;

/**
 * Rewrites rendered HTML for `page`. With entries: the generic client tag
 * becomes the page's own tags. Without: every framework script (client
 * bundle, route data, pledge manifest) is removed — zero JS.
 */
export function injectRouteAssets(html: string, page: PageAssets): string {
  if (page.scripts.length === 0) {
    return html.replace(CLIENT_TAG_RE, '').replace(FRAMEWORK_DATA_RE, '').replace(PLEDGE_MANIFEST_RE, '');
  }
  if (!CLIENT_TAG_RE.test(html)) return html;
  return html.replace(CLIENT_TAG_RE, () => routeAssetTags(page));
}
