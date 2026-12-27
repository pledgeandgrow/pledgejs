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
  /** Set on pages from the dev route table (no integrity; CSS still comes from pledgejs in dev). */
  dev?: true;
}
export interface RouteAssets {
  version: 1;
  pages: Record<string, PageAssets>;
  /** Answers that are not one of the pages: not-found, global-error and .mdx files (styles only). */
  documents?: Record<string, PageAssets>;
  integrity: Record<string, string>;
  /** CONTRACT-V3 §4 / ROADMAP-2 goal 123: import map for stable chunk hashes.
   * `@pp-chunk/<name>` → client chunk URL + SRI integrity. Injected into
   * `<head>` before any module script/modulepreload. */
  import_map?: {
    imports: Record<string, string>;
    integrity: Record<string, string>;
  };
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
  for (const [file, p] of [...Object.entries(r.pages), ...Object.entries(r.documents ?? {})]) {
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
  const key = file.slice(root.length + 1);
  return assets.pages[key] ?? assets.documents?.[key] ?? null;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export interface InjectOptions {
  /** Per-request CSP nonce for the injected scripts and modulepreloads. */
  nonce?: string;
  /** CONTRACT-V3 §4 import map — rendered before any module script/modulepreload. */
  importMap?: { imports: Record<string, string>; integrity: Record<string, string> };
}

const nonceAttr = (o?: InjectOptions) => (o?.nonce ? ` nonce="${esc(o.nonce)}"` : '');

/** Head tags for one page: import map, styles, then modulepreloads (dependencies first). */
export function routeHeadTags(page: PageAssets, o?: InjectOptions): string {
  const out: string[] = [];
  // Import map first — must precede any module script/modulepreload so the
  // browser can resolve `@pp-chunk/<name>` specifiers (CONTRACT-V3 §4).
  if (o?.importMap) {
    const entries = Object.entries(o.importMap.imports);
    if (entries.length > 0) {
      const mapJson = JSON.stringify(o.importMap).replace(/</g, '\\u003c');
      const nonceAttr = o?.nonce ? ` nonce="${esc(o.nonce)}"` : '';
      out.push(`<script type="importmap"${nonceAttr}>${mapJson}</script>`);
    }
  }
  for (const s of page.styles) out.push(`<link rel="stylesheet" href="${esc(s.url)}" integrity="${esc(s.integrity)}" crossorigin="anonymous" />`);
  for (const p of page.preload) out.push(`<link rel="modulepreload"${nonceAttr(o)} href="${esc(p.url)}" integrity="${esc(p.integrity)}" crossorigin="anonymous" />`);
  return out.join('\n  ');
}

/** Entry scripts for one page (runtime first). */
export function routeScriptTags(page: PageAssets, o?: InjectOptions): string {
  // Dev entries (pledgepack's dev server, transformed on demand) carry no integrity.
  const sri = (s: AssetRef) => (s.integrity ? ` integrity="${esc(s.integrity)}" crossorigin="anonymous"` : '');
  return page.scripts.map((s) => `<script type="module"${nonceAttr(o)} src="${esc(s.url)}"${sri(s)}></script>`).join('\n  ');
}

/** Every tag for one page (head tags, then scripts). */
export function routeAssetTags(page: PageAssets, o?: InjectOptions): string {
  return [routeHeadTags(page, o), routeScriptTags(page, o)].filter(Boolean).join('\n  ');
}

const CLIENT_TAG_RE = /<script\b[^>]*\bsrc="\/__pledge__\/client(?:\.[0-9a-f]+)?\.js"[^>]*><\/script>/i;
const CLIENT_TAG_RE_G = new RegExp(CLIENT_TAG_RE.source, 'gi');
/**
 * The React Server Components path's generated `rsc-client.js` (ROADMAP-2
 * goal 107): in a CONTRACT-V3 build the page's own entries hydrate it, so the
 * tag is replaced like the client tag — nothing pledgejs hashes itself is
 * served.
 */
const RSC_CLIENT_TAG_RE = /<script\b[^>]*\bsrc="\/__pledge__\/rsc-client(?:\.[0-9a-f]+)?\.js"[^>]*><\/script>/i;
const RSC_CLIENT_TAG_RE_G = new RegExp(RSC_CLIENT_TAG_RE.source, 'gi');
const ANY_CLIENT_TAG_RE_G = new RegExp(`${CLIENT_TAG_RE.source}|${RSC_CLIENT_TAG_RE.source}`, 'gi');
const FRAMEWORK_DATA_RE = /<script\b[^>]*>window\.__PLEDGE_(?:ROUTE|ENV|DEHYDRATED)__=[^<]*<\/script>|<script type="application\/json" id="__pledge_(?:route|env|dehydrated)__">[^<]*<\/script>/gi;
/** pledgejs's own stylesheet; pledgepack's CSS replaces it when the manifest lists the page's styles. */
const CLIENT_CSS_RE = /<link\b[^>]*\bhref="\/__pledge__\/client(?:\.[0-9a-f]+)?\.css"[^>]*>\s*/gi;
const PLEDGE_MANIFEST_RE = /<script id="__pledge_manifest__" type="application\/json">[^<]*<\/script>/gi;

/**
 * pledgejs's own `client.css` link goes when the manifest styles the page —
 * and on every page of a production build (goal 107: the page's CSS is what
 * it and its layouts import, built and hashed by pledgepack). Dev keeps it.
 */
function dropsClientCss(page: PageAssets): boolean {
  return page.styles.length > 0 || page.dev !== true;
}

/** Replaces the first client (or RSC client) tag with `scripts` and removes the others. */
function replaceClientTags(html: string, scripts: string): string {
  let done = false;
  return html.replace(ANY_CLIENT_TAG_RE_G, () => {
    if (done) return '';
    done = true;
    return scripts;
  });
}

/**
 * Rewrites rendered HTML for `page`. With entries: the generic client tag
 * (or the RSC path's `rsc-client.js` tag) becomes the page's own module
 * scripts, and styles + modulepreloads go into the head. Without: every
 * framework script (client bundle, RSC client, route data, pledge manifest)
 * is removed — zero JS. The styles go into the head either way.
 */
export function injectRouteAssets(html: string, page: PageAssets, o?: InjectOptions): string {
  if (dropsClientCss(page)) html = html.replace(CLIENT_CSS_RE, '');
  // Without a client tag the page needs no script: an error page of a page
  // with islands, say. It needs its styles all the same.
  const runs = page.scripts.length > 0 && (CLIENT_TAG_RE.test(html) || RSC_CLIENT_TAG_RE.test(html));
  const out = runs ? replaceClientTags(html, routeScriptTags(page, o)) : page.scripts.length === 0 ? stripFrameworkScripts(html) : html;
  // A page can pass here twice (once rendered, once as the answer).
  const styles = page.styles.filter((s) => !out.includes(`href="${esc(s.url)}"`));
  const head = routeHeadTags({ ...page, styles, preload: runs ? page.preload : [] }, o);
  return head ? addToHead(out, head) : out;
}

function stripFrameworkScripts(html: string): string {
  return html.replace(CLIENT_TAG_RE_G, '').replace(RSC_CLIENT_TAG_RE_G, '').replace(FRAMEWORK_DATA_RE, '').replace(PLEDGE_MANIFEST_RE, '');
}

/** Inserts tags before `</head>` (or at the start when there is no head). */
function addToHead(html: string, tags: string): string {
  const i = html.search(/<\/head>/i);
  if (i === -1) return `${tags}\n${html}`;
  return `${html.slice(0, i)}  ${tags}\n${html.slice(i)}`;
}

/**
 * Streaming version of `injectRouteAssets` for streamed HTML responses
 * (loading.tsx, PPR). Head tags go in before `</head>`; the client tag is
 * replaced (or, on zero-JS pages, framework scripts removed) wherever it
 * appears. Text from the last unclosed `<` is held back between chunks so a
 * tag split across chunks is still matched (flushed past 256 KiB).
 */
export function injectRouteAssetsStream(body: ReadableStream<Uint8Array>, page: PageAssets, o?: InjectOptions): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const zeroJs = page.scripts.length === 0;
  const headTags = zeroJs ? (page.styles.length ? routeHeadTags({ ...page, preload: [] }, o) : '') : routeHeadTags(page, o);
  let headDone = !headTags;
  let pending = '';
  let scriptsDone = false;
  const rewrite = (text: string): string => {
    if (dropsClientCss(page)) text = text.replace(CLIENT_CSS_RE, '');
    let t = zeroJs
      ? stripFrameworkScripts(text)
      : text.replace(ANY_CLIENT_TAG_RE_G, () => {
          if (scriptsDone) return '';
          scriptsDone = true;
          return routeScriptTags(page, o);
        });
    if (!headDone) {
      const i = t.search(/<\/head>/i);
      if (i !== -1) {
        t = `${t.slice(0, i)}  ${headTags}\n${t.slice(i)}`;
        headDone = true;
      }
    }
    return t;
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            if (pending) controller.enqueue(encoder.encode(rewrite(pending + decoder.decode())));
            controller.close();
            return;
          }
          pending += decoder.decode(value, { stream: true });
          const cut = pending.lastIndexOf('<');
          const closed = cut === -1 || pending.indexOf('>', cut) !== -1;
          // Hold back an unterminated tag — and a script element whose
          // closing tag has not arrived — unless the buffer grew too large.
          const openScript = pending.toLowerCase().lastIndexOf('<script');
          const scriptOpen = openScript !== -1 && pending.toLowerCase().indexOf('</script>', openScript) === -1;
          let emitUpTo = pending.length;
          if (scriptOpen) emitUpTo = openScript;
          else if (!closed) emitUpTo = cut;
          if (pending.length > 256 * 1024) emitUpTo = pending.length;
          if (emitUpTo > 0) {
            const out = rewrite(pending.slice(0, emitUpTo));
            pending = pending.slice(emitUpTo);
            controller.enqueue(encoder.encode(out));
            return;
          }
        }
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });
}

/**
 * CONTRACT-V3 §6 (ROADMAP-2 goals 113, 116): the dev route table written by
 * `pledge dev` (`.pledge/dev-route-assets.json`). Each page loads the same
 * generated entries as in production, served and transformed by pledgepack's
 * dev server under `/.pledge/gen/client/`.
 */
export interface DevRouteAssets {
  version: 1;
  fastRefresh: boolean;
  pages: Record<string, { path: string; hydration: 'full' | 'islands' | 'none'; scripts: string[] }>;
}

const DEV_ENTRY_URL_RE = /^\/\.pledge\/gen\/client\/[A-Za-z0-9._@/-]+\.(?:tsx|ts|jsx|js)$/;

/** Validates a parsed dev route table; throws on anything unexpected. */
export function parseDevRouteAssets(raw: unknown): DevRouteAssets {
  const r = raw as DevRouteAssets;
  if (!r || r.version !== 1 || typeof r.pages !== 'object' || r.pages === null || typeof r.fastRefresh !== 'boolean') {
    throw new Error('dev-route-assets.json: unsupported or malformed document');
  }
  for (const [file, p] of Object.entries(r.pages)) {
    if (!p || !Array.isArray(p.scripts) || !p.scripts.every((u) => typeof u === 'string' && DEV_ENTRY_URL_RE.test(u) && !u.includes('..'))) {
      throw new Error(`dev-route-assets.json: bad scripts for ${file.slice(0, 80)}`);
    }
    if (p.hydration !== 'full' && p.hydration !== 'islands' && p.hydration !== 'none') throw new Error(`dev-route-assets.json: bad hydration for ${file.slice(0, 80)}`);
  }
  return r;
}

/** The dev route table as a `RouteAssets` (no integrity, no preload: dev modules are fetched on demand). */
export function devRouteAssetsAsRouteAssets(dev: DevRouteAssets): RouteAssets {
  const pages: Record<string, PageAssets> = {};
  for (const [file, p] of Object.entries(dev.pages)) {
    pages[file] = { path: p.path, hydration: p.hydration, scripts: p.scripts.map((url) => ({ url, integrity: '' })), preload: [], styles: [], js: { raw: 0, gzip: 0, brotli: 0 }, dev: true };
  }
  return { version: 1, pages, integrity: {} };
}
