/**
 * `pledge onion`: serving the app as a Tor onion service (docs/onion.md).
 *
 *   pledge onion torrc [--output <file>]   the torrc block (forwarding, circuit IDs, DoS and PoW defenses)
 *   pledge onion check [--json]            no page loads anything from a clearnet host (exit 1 otherwise)
 *
 * `pledge build` runs the check when `onion` is configured (unless
 * `onion.noClearnet: false`). A font, script, stylesheet or image fetched
 * from a clearnet host tells that host (and whoever watches it) when someone
 * visits the onion service, and leaves Tor at an exit relay; outside Tor
 * Browser it can reveal the visitor's own address. Links (`<a href>`) are
 * not loads: the visitor decides to follow them.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';

export interface ClearnetLoad {
  file: string;
  line: number;
  url: string;
  kind: string;
}

type Kind = 'html' | 'css' | 'js';

/** Attribute loads in HTML, SVG and JSX: the attribute names that fetch. */
const ATTR_RE = /\b(src|srcset|poster|data|background|href|xlink:href|action|formaction|manifest|imagesrcset)\s*=\s*\{?\s*["'`]([^"'`]*)["'`]/gi;
/** Elements whose `href` fetches (a `<link rel=stylesheet|icon|preload…>`, SVG `<image>`, `<use>`, `<feImage>`). */
const HREF_LOADS = /^(link|image|use|feimage|script)$/i;
const CSS_URL_RE = /url\(\s*["']?(https?:\/\/[^"')\s]+)|@import\s+["'](https?:\/\/[^"']+)/gi;
const JS_LOAD_RE = /\b(?:import\s*\(|from\s+|fetch\s*\(|new\s+(?:WebSocket|EventSource|Worker|SharedWorker)\s*\(|importScripts\s*\(|navigator\.sendBeacon\s*\()\s*["'`]((?:https?|wss?):\/\/[^"'`]+)/g;
const META_REFRESH_RE = /<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["'][^"']*url\s*=\s*(https?:\/\/[^"'\s>]+)/gi;

/** A URL that reaches a clearnet host (absolute http(s)/ws(s), or protocol-relative) and not an onion one. */
export function isClearnetUrl(url: string): boolean {
  const u = url.trim();
  let host: string;
  if (/^(https?|wss?):\/\//i.test(u)) host = u.replace(/^[a-z]+:\/\//i, '');
  else if (u.startsWith('//')) host = u.slice(2);
  else return false;
  host = host.split(/[/?#:\s]/)[0].toLowerCase();
  if (!host || host.includes('${')) return false;
  return !host.endsWith('.onion');
}

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

/** The clearnet loads in one file's text. */
export function findClearnetLoads(text: string, kind: Kind, file = ''): ClearnetLoad[] {
  const out: ClearnetLoad[] = [];
  const add = (index: number, url: string, what: string) => out.push({ file, line: lineOf(text, index), url, kind: what });
  if (kind === 'html' || kind === 'js') {
    for (const m of text.matchAll(ATTR_RE)) {
      const attr = m[1].toLowerCase();
      const urls = attr.endsWith('srcset') ? m[2].split(',').map((c) => c.trim().split(/\s+/)[0]) : [m[2]];
      if (!urls.some(isClearnetUrl)) continue;
      // Only attributes inside a tag (HTML, SVG or JSX), not `action = "https://…"` in code.
      const tag = /<([a-zA-Z][\w:.-]*)[^<>]*$/.exec(text.slice(Math.max(0, m.index! - 2000), m.index!))?.[1];
      if (!tag) continue;
      if (attr === 'href' || attr === 'xlink:href') {
        if (!HREF_LOADS.test(tag)) continue;
        // `<link rel="canonical|alternate|me|…">` names a page, it loads nothing.
        const tagText = text.slice(text.lastIndexOf('<', m.index!), text.indexOf('>', m.index!) + 1);
        if (/^link$/i.test(tag) && /\brel\s*=\s*["']?(canonical|alternate|me|author|license|help|search|next|prev|bookmark|external|nofollow)\b/i.test(tagText)) continue;
        add(m.index!, urls.find(isClearnetUrl)!, `<${tag.toLowerCase()} href>`);
      } else if (attr === 'action' || attr === 'formaction') {
        add(m.index!, m[2], 'form submits to');
      } else {
        add(m.index!, urls.find(isClearnetUrl)!, attr);
      }
    }
    for (const m of text.matchAll(META_REFRESH_RE)) if (isClearnetUrl(m[1])) add(m.index!, m[1], 'meta refresh');
    // Markdown images: ![alt](https://…)
    if (/\.mdx?$/i.test(file)) for (const m of text.matchAll(/!\[[^\]]*\]\(\s*<?((?:https?:)?\/\/[^)\s>]+)/g)) if (isClearnetUrl(m[1])) add(m.index!, m[1], 'markdown image');
  }
  if (kind === 'html' || kind === 'css' || kind === 'js') {
    for (const m of text.matchAll(CSS_URL_RE)) {
      const url = m[1] ?? m[2];
      if (isClearnetUrl(url)) add(m.index!, url, m[2] ? '@import' : 'css url()');
    }
  }
  if (kind === 'js') {
    for (const m of text.matchAll(JS_LOAD_RE)) if (isClearnetUrl(m[1])) add(m.index!, m[1], 'script load');
  }
  return out;
}

const KIND_BY_EXT: Record<string, Kind> = {
  '.html': 'html', '.htm': 'html', '.svg': 'html', '.css': 'css',
  '.js': 'js', '.mjs': 'js', '.jsx': 'js', '.tsx': 'js', '.ts': 'js', '.mts': 'js', '.mdx': 'js', '.md': 'html',
};
const SKIP_DIRS = new Set(['node_modules', '.git', '.pledge-cache', 'server', '__pledge__', 'report']);

function* files(dir: string): Generator<string> {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) {
    const p = join(dir, n);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(n)) yield* files(p);
    } else if (st.size < 8 * 1024 * 1024 && KIND_BY_EXT[extname(n).toLowerCase()]) yield p;
  }
}

/**
 * Every clearnet load in the app's sources (app dir, components, public) and
 * in what the build sends to browsers (client bundles, static pages). The
 * server bundles are skipped: the server's own requests are governed by the
 * egress allowlist (`pledge audit`), not by this check.
 */
export function scanForClearnet(config: PledgeConfig): ClearnetLoad[] {
  const root = resolve(config.rootDir);
  const outDir = typeof config.outDir === 'string' ? config.outDir : '.pledge';
  const dirs = [config.appDir ?? 'app', 'components', 'src', config.publicDir ?? 'public', outDir].map((d) => join(root, d)).filter(existsSync);
  const seen = new Set<string>();
  const out: ClearnetLoad[] = [];
  for (const dir of dirs) {
    for (const f of files(dir)) {
      if (seen.has(f)) continue;
      seen.add(f);
      const rel = relative(root, f).split('\\').join('/');
      // Server bundles in the build output are not sent to browsers.
      if (rel.startsWith(`${outDir}/server/`)) continue;
      out.push(...findClearnetLoads(readFileSync(f, 'utf8'), KIND_BY_EXT[extname(f).toLowerCase()], rel));
    }
  }
  return out;
}

export function formatClearnetLoads(loads: ClearnetLoad[]): string[] {
  if (!loads.length) return ['  ✓ No page loads anything from a clearnet host.'];
  return [
    `  ✖ ${loads.length} clearnet load${loads.length === 1 ? '' : 's'}: each tells a clearnet host when someone visits the onion service.`,
    ...loads.map((l) => `    ${l.file}:${l.line}  ${l.kind} ${l.url}`),
    '',
    '    Serve the file from the app (public/, or a self-hosted font), or from an onion host.',
    '    Set onion.noClearnet: false only if every visitor uses Tor Browser and the third party is acceptable.',
  ];
}

export interface OnionCommandOptions {
  json?: boolean;
  output?: string;
}

export async function onionCommand(sub: string | undefined, config: PledgeConfig, options: OnionCommandOptions = {}): Promise<number> {
  if (!config.onion) {
    console.error('  ✖ No onion service configured: set `onion: { address: "http://<v3 address>.onion" }` in pledge.config.ts (docs/onion.md).');
    return 1;
  }
  if (sub === 'torrc') {
    const { onionTorrc } = await import('pledgestack-server');
    const text = onionTorrc(config.onion, config);
    if (options.output) {
      writeFileSync(resolve(options.output), text);
      console.error(`  ✓ Wrote ${options.output}`);
    } else process.stdout.write(text);
    return 0;
  }
  if (sub === 'check') {
    const loads = scanForClearnet(config);
    if (options.json) process.stdout.write(`${JSON.stringify({ loads }, null, 2)}\n`);
    else for (const l of formatClearnetLoads(loads)) console.error(l);
    return loads.length ? 1 : 0;
  }
  console.error('  Usage: pledge onion torrc [--output <file>] | pledge onion check [--json]');
  return 1;
}
