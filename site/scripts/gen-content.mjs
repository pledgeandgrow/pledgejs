#!/usr/bin/env node
/**
 * Turns the repository's Markdown (docs/, README.md, SECURITY.md, VISION.md)
 * into site/lib/generated/content.ts, which the site's pages render. The
 * docs stay the single source: nothing is copied by hand into the site.
 *
 * - PAGES maps each site route to one Markdown file.
 * - `<!-- include: <file>#<anchor> -->` followed by a paragraph: on the site,
 *   that paragraph (the link GitHub readers see) is replaced by the section
 *   under that heading in the other file.
 * - Relative links become site routes when they point at a page of the site,
 *   GitHub URLs when they point at another file of the repository, and fail
 *   the build when they point at nothing. Anchors into site pages are
 *   checked too.
 *
 *   node site/scripts/gen-content.mjs          # write the module
 *   node site/scripts/gen-content.mjs --check  # report problems, write nothing
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inlineText, parseMarkdown } from './markdown.mjs';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = resolve(SITE, '..');
export const REPO_URL = 'https://github.com/pledgeandgrow/pledgejs';

const page = (route, source, section) => ({ route, source, section });

/** Every page of the site, in navigation order. */
export const PAGES = [
  page('/tutorial', 'docs/tutorial/admin-dashboard.md', 'Start'),
  page('/security', 'docs/security-overview.md', 'Security'),
  page('/security/model', 'docs/security.md', 'Security'),
  page('/security/register', 'docs/SECURITY-100.md', 'Security'),
  page('/security/ops-hardening', 'docs/ops-hardening.md', 'Security'),
  page('/security/review-scope', 'docs/security-review-scope.md', 'Security'),
  page('/guides', 'docs/guides/README.md', 'Guides'),
  page('/guides/dashboards', 'docs/guides/dashboards.md', 'Guides'),
  page('/guides/portals', 'docs/guides/portals.md', 'Guides'),
  page('/guides/shops', 'docs/guides/shops.md', 'Guides'),
  page('/guides/js-budgets', 'docs/guides/js-budgets.md', 'Guides'),
  page('/guides/retire-vite', 'docs/guides/retire-vite.md', 'Guides'),
  page('/deploy/targets', 'docs/deploy/targets.md', 'Deploy'),
  page('/deploy/zero-downtime', 'docs/deploy/zero-downtime.md', 'Deploy'),
  page('/deploy/backups', 'docs/deploy/backups.md', 'Deploy'),
  page('/deploy/edge-decision', 'docs/deploy/edge-decision.md', 'Deploy'),
  page('/benchmarks', 'docs/benchmarks.md', 'Reference'),
  page('/reference/architecture', 'docs/architecture.md', 'Reference'),
  page('/reference/diagnostics', 'docs/diagnostics.md', 'Reference'),
  page('/reference/releasing', 'docs/releasing.md', 'Reference'),
  page('/reference/status', 'docs/status/STATUS.md', 'Reference'),
];

/** Sections of VISION.md shown on the landing page. */
const VISION_SECTIONS = { oneSentence: 'in-one-sentence', who: 'who-it-is-for', honesty: 'honesty-rule' };

const problems = [];
const parsed = new Map();

function parseFile(rel) {
  if (!parsed.has(rel)) {
    const abs = join(ROOT, rel);
    if (!existsSync(abs)) throw new Error(`${rel} does not exist`);
    parsed.set(rel, parseMarkdown(readFileSync(abs, 'utf8')));
  }
  return parsed.get(rel);
}

/** The blocks under heading `id` in `blocks`, up to the next heading of the same or a higher level. */
function section(blocks, id, where) {
  const at = blocks.findIndex((b) => b.type === 'heading' && b.id === id);
  if (at < 0) {
    problems.push(`${where}: no heading #${id}`);
    return [];
  }
  const depth = blocks[at].depth;
  const end = blocks.findIndex((b, j) => j > at && b.type === 'heading' && b.depth <= depth);
  return blocks.slice(at + 1, end < 0 ? blocks.length : end);
}

const sourceToRoute = new Map(PAGES.map((p) => [p.source, p.route]));

/** Resolves a link relative to the file it appears in. */
function resolveHref(href, file, anchorChecks) {
  if (/^(https?:|mailto:)/.test(href)) return href;
  if (href.startsWith('#')) {
    anchorChecks.push({ file, target: file, anchor: href.slice(1) });
    return href;
  }
  const [path, anchor] = href.split('#');
  const rel = posix.normalize(posix.join(posix.dirname(file), decodeURI(path))).replace(/\/$/, '');
  if (rel.startsWith('..')) {
    problems.push(`${file}: link ${href} leaves the repository`);
    return href;
  }
  const route = sourceToRoute.get(rel);
  if (route) {
    if (anchor) anchorChecks.push({ file, target: rel, anchor });
    return anchor ? `${route}#${anchor}` : route;
  }
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) {
    problems.push(`${file}: broken link ${href} (${rel} does not exist)`);
    return href;
  }
  return `${REPO_URL}/${statSync(abs).isDirectory() ? 'tree' : 'blob'}/main/${rel}${anchor ? `#${anchor}` : ''}`;
}

/** Copies blocks with includes expanded and links resolved; tags every block with its source file. */
function expand(blocks, file, anchorChecks, depth = 0) {
  const out = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === 'include') {
      const [path, anchor] = b.target.split('#');
      const target = posix.normalize(posix.join(posix.dirname(file), path));
      if (depth > 2) problems.push(`${file}: includes nested too deep`);
      else if (!anchor) problems.push(`${file}: include ${b.target} needs a #heading`);
      else out.push(...expand(section(parseFile(target), anchor, target), target, anchorChecks, depth + 1));
      // The paragraph right after the directive is the GitHub-only fallback.
      if (blocks[i + 1]?.type === 'paragraph') i++;
      else problems.push(`${file}: include ${b.target} must be followed by a fallback paragraph`);
      continue;
    }
    out.push(mapLinks(b, (href) => resolveHref(href, file, anchorChecks)));
  }
  return out;
}

function mapLinks(node, fn) {
  if (Array.isArray(node)) return node.map((n) => mapLinks(n, fn));
  if (!node || typeof node !== 'object') return node;
  const copy = {};
  for (const [k, v] of Object.entries(node)) copy[k] = typeof v === 'object' ? mapLinks(v, fn) : v;
  if (copy.type === 'link') copy.href = fn(node.href);
  return copy;
}

/** Makes heading ids unique per page the way GitHub does (`id`, `id-1`, …). */
function uniqueIds(blocks) {
  const seen = new Map();
  const visit = (list) => {
    for (const b of list) {
      if (b.type === 'heading') {
        const n = seen.get(b.id) ?? 0;
        seen.set(b.id, n + 1);
        if (n) b.id = `${b.id}-${n}`;
      }
      if (b.type === 'quote') visit(b.children);
      if (b.type === 'list') for (const item of b.items) visit(item);
    }
  };
  visit(blocks);
  return blocks;
}

function headings(blocks) {
  const out = [];
  const visit = (list) => {
    for (const b of list) {
      if (b.type === 'heading') out.push(b);
      if (b.type === 'quote') visit(b.children);
    }
  };
  visit(blocks);
  return out;
}

export function buildContent() {
  problems.length = 0;
  const anchorChecks = [];
  const pages = PAGES.map((p) => {
    const blocks = uniqueIds(expand(parseFile(p.source), p.source, anchorChecks));
    const hs = headings(blocks);
    const h1 = hs.find((h) => h.depth === 1);
    if (!h1) problems.push(`${p.source}: no # title`);
    return {
      ...p,
      title: h1 ? inlineText(h1.children) : p.route,
      blocks,
      toc: hs.filter((h) => h.depth === 2 || h.depth === 3).map((h) => ({ depth: h.depth, id: h.id, text: inlineText(h.children) })),
    };
  });
  const ids = new Map(pages.map((p) => [p.source, new Set(headings(p.blocks).map((h) => h.id))]));
  for (const c of anchorChecks) {
    const set = ids.get(c.target);
    if (set && !set.has(c.anchor)) problems.push(`${c.file}: link to ${c.target}#${c.anchor}: no such heading on the site page`);
  }
  const vision = {};
  for (const [key, id] of Object.entries(VISION_SECTIONS)) vision[key] = expand(section(parseFile('VISION.md'), id, 'VISION.md'), 'VISION.md', []);
  const nav = [];
  for (const p of pages) {
    let s = nav.find((n) => n.section === p.section);
    if (!s) nav.push((s = { section: p.section, items: [] }));
    s.items.push({ route: p.route, title: p.title });
  }
  return { pages, nav, vision, problems: [...problems] };
}

function main() {
  const { pages, nav, vision, problems: found } = buildContent();
  if (found.length) {
    console.error(`✗ ${found.length} docs site content problem(s):`);
    for (const p of found) console.error(`  ${p}`);
    return 1;
  }
  if (!process.argv.includes('--check')) {
    const out = join(SITE, 'lib', 'generated', 'content.ts');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, [
      '// Generated by site/scripts/gen-content.mjs from the repository\'s Markdown. Do not edit.',
      "import type { Block, NavSection, SitePage } from '../content-types';",
      '',
      `export const PAGES: SitePage[] = ${JSON.stringify(pages)};`,
      '',
      `export const NAV: NavSection[] = ${JSON.stringify(nav)};`,
      '',
      `export const VISION: Record<'oneSentence' | 'who' | 'honesty', Block[]> = ${JSON.stringify(vision)};`,
      '',
    ].join('\n'));
  }
  console.log(`✓ ${pages.length} pages from ${new Set(PAGES.map((p) => p.source)).size} Markdown files${process.argv.includes('--check') ? ' (checked)' : ' → site/lib/generated/content.ts'}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
