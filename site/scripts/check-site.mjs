#!/usr/bin/env node
/**
 * Checks the assembled docs site (site/dist):
 *
 * - every route in gen-content's PAGES, and the landing page, was written;
 * - no page ships a script (<script>, on* handlers, javascript: URLs) or an
 *   inline style, and every page carries the site's CSP;
 * - every internal link resolves to a written page, and every #anchor to an
 *   id on that page.
 *
 *   node site/scripts/check-site.mjs [dir]   # default: site/dist
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAGES } from './gen-content.mjs';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** `/` → index.html, `/a/b` → a/b.html (the static export's file layout). */
export function fileForRoute(route) {
  return route === '/' ? 'index.html' : `${route.replace(/^\/|\/$/g, '')}.html`;
}

function htmlFiles(dir, sub = '') {
  const out = [];
  for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...htmlFiles(dir, rel));
    else if (e.name.endsWith('.html')) out.push(rel);
  }
  return out;
}

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"');

export function checkSite(dir = join(SITE, 'dist')) {
  const problems = [];
  if (!existsSync(dir)) return [`${dir} does not exist (run pnpm site:build)`];
  const files = htmlFiles(dir);
  const ids = new Map();
  for (const f of files) {
    const html = readFileSync(join(dir, f), 'utf8');
    ids.set(f, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => decode(m[1]))));
  }
  for (const route of ['/', ...PAGES.map((p) => p.route)]) {
    if (!ids.has(fileForRoute(route))) problems.push(`${route}: ${fileForRoute(route)} was not written`);
  }
  let links = 0;
  for (const f of files) {
    const html = readFileSync(join(dir, f), 'utf8');
    if (/<script\b/i.test(html)) problems.push(`${f}: contains a <script> element`);
    if (/\son[a-z]+\s*=/i.test(html.replace(/<pre[\s\S]*?<\/pre>|<code>[\s\S]*?<\/code>/g, ''))) problems.push(`${f}: contains an inline event handler`);
    if (/\sstyle="/i.test(html)) problems.push(`${f}: contains an inline style attribute (blocked by the CSP)`);
    if (/(href|src)="\s*javascript:/i.test(html)) problems.push(`${f}: contains a javascript: URL`);
    if (!/<meta http-equiv="Content-Security-Policy" content="default-src &#x27;none&#x27;;/.test(html)) problems.push(`${f}: missing the site's Content-Security-Policy`);
    for (const m of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
      const href = decode(m[1]);
      if (/^(https?:|mailto:)/.test(href)) continue;
      links++;
      const [path, anchor] = href.split('#');
      let target = f;
      if (path) {
        if (!path.startsWith('/')) { problems.push(`${f}: relative link ${href}`); continue; }
        const asset = path.slice(1);
        if (/\.[a-z0-9]+$/i.test(asset)) {
          if (!existsSync(join(dir, asset))) problems.push(`${f}: link to missing file ${href}`);
          continue;
        }
        target = fileForRoute(path);
      }
      if (!ids.has(target)) { problems.push(`${f}: link to missing page ${href}`); continue; }
      if (anchor && !ids.get(target).has(anchor)) problems.push(`${f}: link to ${href}: no id "${anchor}" on ${target}`);
    }
  }
  return { problems, pages: files.length, links };
}

function main() {
  const dir = resolve(process.argv[2] ?? join(SITE, 'dist'));
  const result = checkSite(dir);
  const problems = Array.isArray(result) ? result : result.problems;
  if (problems.length) {
    console.error(`✗ ${problems.length} problem(s) in the built docs site (${relative(process.cwd(), dir) || dir}):`);
    for (const p of problems) console.error(`  ${p}`);
    return 1;
  }
  console.log(`✓ ${result.pages} pages, ${result.links} internal links and anchors resolve; no scripts, no inline styles, CSP on every page`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
