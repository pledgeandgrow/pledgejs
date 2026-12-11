/**
 * ROADMAP goal 56 (no third-party requests by default) and 62 (Tor-friendly):
 * finds references in built HTML/CSS/JS that would make the browser contact
 * another origin — `<script src>`, stylesheet/font/preconnect `<link>`s,
 * `<img>`/`<iframe>`/media sources, form actions, CSS `url()`/`@import`,
 * and JS `import`/`fetch`/`WebSocket`/`EventSource`/`sendBeacon` targets.
 *
 * Deliberately not flagged: plain `<a href>` navigation links, `<link
 * rel=canonical|alternate>`, XML namespaces and URL strings that are never
 * requested (React's production error-message links, licence comments).
 *
 * Pure string scanning — `pledge build` runs it over the output directory
 * (see packages/cli/src/commands/build.ts) and prints a warning per origin.
 */

export type ExternalOriginKind = 'html' | 'css' | 'js';

export interface ExternalOriginRef {
  /** The origin contacted, e.g. `https://fonts.googleapis.com`. */
  origin: string;
  /** The full reference as written. */
  url: string;
  /** What makes the browser request it, e.g. `<script src>` or `css url()`. */
  via: string;
}

/** Fetching `<link rel>` values (everything else — canonical, alternate… — is metadata). */
const FETCHING_LINK_RELS = /\b(stylesheet|preload|modulepreload|prefetch|preconnect|dns-prefetch|icon|apple-touch-icon|manifest|prerender)\b/i;

const HTML_SRC_ATTRS: Array<{ tag: string; attr: string }> = [
  { tag: 'script', attr: 'src' },
  { tag: 'img', attr: 'src' },
  { tag: 'img', attr: 'srcset' },
  { tag: 'source', attr: 'src' },
  { tag: 'source', attr: 'srcset' },
  { tag: 'iframe', attr: 'src' },
  { tag: 'frame', attr: 'src' },
  { tag: 'embed', attr: 'src' },
  { tag: 'object', attr: 'data' },
  { tag: 'video', attr: 'src' },
  { tag: 'video', attr: 'poster' },
  { tag: 'audio', attr: 'src' },
  { tag: 'track', attr: 'src' },
  { tag: 'input', attr: 'src' },
  { tag: 'form', attr: 'action' },
  { tag: 'button', attr: 'formaction' },
  { tag: 'input', attr: 'formaction' },
  { tag: 'meta', attr: 'content' },
];

function originOf(url: string): string | null {
  const trimmed = url.trim();
  const abs = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  if (!/^(https?|wss?):\/\//i.test(abs)) return null;
  try {
    return new URL(abs).origin;
  } catch {
    return null;
  }
}

function attr(tagSource: string, name: string): string | undefined {
  const re = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tagSource);
  return m ? (m[2] ?? m[3] ?? m[4]) : undefined;
}

function pushUrl(out: ExternalOriginRef[], url: string, via: string): void {
  const origin = originOf(url);
  if (origin) out.push({ origin, url: url.trim(), via });
}

function scanCss(css: string, out: ExternalOriginRef[], prefix = 'css'): void {
  for (const m of css.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi)) pushUrl(out, m[2], `${prefix} url()`);
  for (const m of css.matchAll(/@import\s+(["'])([^"']+)\1/gi)) pushUrl(out, m[2], `${prefix} @import`);
}

function scanHtml(html: string, out: ExternalOriginRef[]): void {
  for (const m of html.matchAll(/<([a-z][a-z0-9-]*)\b[^>]*>/gi)) {
    const tag = m[1].toLowerCase();
    const src = m[0];
    if (tag === 'link') {
      const rel = attr(src, 'rel') ?? '';
      const href = attr(src, 'href');
      if (href && FETCHING_LINK_RELS.test(rel)) pushUrl(out, href, `<link rel=${rel}>`);
      continue;
    }
    for (const { tag: t, attr: a } of HTML_SRC_ATTRS) {
      if (t !== tag) continue;
      const v = attr(src, a);
      if (v === undefined) continue;
      if (tag === 'meta') {
        // <meta http-equiv=refresh content="0; url=https://…">
        if (/http-equiv\s*=\s*["']?refresh/i.test(src)) {
          const u = /url\s*=\s*(.+)$/i.exec(v)?.[1];
          if (u) pushUrl(out, u.replace(/^['"]|['"]$/g, ''), '<meta refresh>');
        }
        continue;
      }
      if (a === 'srcset') {
        for (const part of v.split(',')) pushUrl(out, part.trim().split(/\s+/)[0] ?? '', `<${tag} srcset>`);
      } else pushUrl(out, v, `<${tag} ${a}>`);
    }
    const style = attr(src, 'style');
    if (style) scanCss(style, out, 'inline style');
  }
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) scanCss(m[1], out, '<style>');
  for (const m of html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) scanJs(m[1], out, 'inline script');
}

function scanJs(js: string, out: ExternalOriginRef[], prefix = 'js'): void {
  const Q = `(["'\`])((?:https?|wss?):\\/\\/[^"'\`\\s]+|\\/\\/[^"'\`\\s/][^"'\`\\s]*)\\1`;
  const patterns: Array<[RegExp, string]> = [
    [new RegExp(`\\bimport\\s*\\(\\s*${Q}`, 'g'), 'import()'],
    [new RegExp(`\\b(?:import|export)\\b[^;'"\`]*?\\bfrom\\s*${Q}`, 'g'), 'import'],
    [new RegExp(`\\bimport\\s*${Q}`, 'g'), 'import'],
    [new RegExp(`\\bfetch\\s*\\(\\s*${Q}`, 'g'), 'fetch()'],
    [new RegExp(`\\bnew\\s+(?:WebSocket|EventSource|Worker|SharedWorker)\\s*\\(\\s*${Q}`, 'g'), 'new WebSocket/EventSource/Worker'],
    [new RegExp(`\\bsendBeacon\\s*\\(\\s*${Q}`, 'g'), 'sendBeacon()'],
    [new RegExp(`\\bimportScripts\\s*\\(\\s*${Q}`, 'g'), 'importScripts()'],
  ];
  for (const [re, via] of patterns) {
    for (const m of js.matchAll(re)) {
      pushUrl(out, m[2], `${prefix} ${via}`);
    }
  }
}

/** Kind of a built file by extension, or null when it is not scanned. */
export function externalOriginKind(fileName: string): ExternalOriginKind | null {
  if (/\.html?$/i.test(fileName)) return 'html';
  if (/\.css$/i.test(fileName)) return 'css';
  if (/\.(m?js|cjs)$/i.test(fileName)) return 'js';
  return null;
}

/**
 * Lists the third-party origins a built HTML/CSS/JS file would make the
 * browser contact. `allow` holds origins the app opted into (e.g. its own
 * public URL or a declared CDN); matching references are not reported.
 */
export function findExternalOrigins(
  source: string,
  kind: ExternalOriginKind,
  options: { allow?: readonly string[] } = {},
): ExternalOriginRef[] {
  const out: ExternalOriginRef[] = [];
  if (kind === 'html') scanHtml(source, out);
  else if (kind === 'css') scanCss(source, out);
  else scanJs(source, out);
  const allow = new Set((options.allow ?? []).map((o) => originOf(o) ?? o));
  const seen = new Set<string>();
  return out.filter((r) => {
    if (allow.has(r.origin)) return false;
    const key = `${r.via}\u0000${r.url}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
