/**
 * CONTRACT-V3 §2 `entries`: the client entry files pledgejs generates for
 * pledgepack (ROADMAP-2 goals 101–104).
 *
 * - `runtime` — framework bootstrap shared by every page that ships JS;
 * - `route:<path>` — route-level hydration for one page: imports only that
 *   page and the layout/error/loading/template/not-found files of its
 *   ancestor segments (goal 102);
 * - `island:<Name>` — one `*.island.tsx` component, hydrated on its own
 *   (goal 103), or one `*.sprout.tsx` sprout, grown by `mountSprout()`
 *   (docs/design/html-renderer-and-sprouts.md; same entry kind, so
 *   pledgepack's CONTRACT-V3 schema is unchanged).
 *
 * A page picks its mode with `export const hydration = 'full' | 'islands' |
 * 'none'` (default `config.hydration ?? 'full'`). `islands` ships only the
 * islands the page or its layouts import directly; with none, and with
 * `none`, the page ships no JS at all (goal 104).
 */

import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { writeSharedFile } from './dev-sessions';

/** Generated entry files live here, relative to the project root (CONTRACT-V3 §2). */
export const GEN_CLIENT_DIR = '.pledge/gen/client';

export type HydrationMode = 'full' | 'islands' | 'none';
export type EntryKind = 'runtime' | 'route' | 'island';

export interface PolicyEntry {
  id: string;
  kind: EntryKind;
  /** Project-relative, forward slashes. */
  file: string;
  routes?: string[];
}

export interface ClientRouteFile {
  /** Relative to the app dir, forward slashes. */
  relativePath: string;
  convention: string;
  /** pledgestack-client route-map pattern (`/orders/[id]`). */
  routePattern: string;
}

export interface PageEntryPlan {
  /** Project-relative page file (`app/orders/page.tsx`) — the key the server looks pages up by. */
  pageFile: string;
  /** pledgepack route path (`/orders/:id`). */
  path: string;
  hydration: HydrationMode;
  /** Entry ids this page loads (runtime first), empty for zero-JS pages. */
  entries: string[];
}

export interface ClientEntryPlan {
  entries: PolicyEntry[];
  pages: PageEntryPlan[];
  /** Generated file path (project-relative) → contents. */
  files: Record<string, string>;
}

/** Conventions whose default export hydrates client-side. */
export const CLIENT_ROUTE_CONVENTIONS = new Set(['page', 'layout', 'loading', 'error', 'global-error', 'template', 'not-found']);

const toPosix = (p: string) => p.split(/[\\/]/).join('/');

/** Scans the app dir for component conventions (route groups and parallel slots add no URL segment). */
export function scanClientRouteFiles(appDir: string): ClientRouteFile[] {
  const results: ClientRouteFile[] = [];
  // .mdx pages need pledgejs's own transform, which pledgepack's client
  // build does not run: they render on the server and ship no JS.
  const fileRe = /\.(tsx|ts|jsx|js)$/;
  const walk = (dir: string, prefix: string) => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const entry of names) {
      const fullPath = join(dir, entry);
      let st;
      try {
        st = statSync(fullPath);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (entry.startsWith('.') || entry === 'node_modules') continue;
        let segment = entry;
        if (/^\([^)]+\)$/.test(segment) || segment.startsWith('@')) segment = '';
        walk(fullPath, `${prefix}/${segment}`);
      } else if (st.isFile() && fileRe.test(entry)) {
        const base = entry.replace(fileRe, '');
        if (!CLIENT_ROUTE_CONVENTIONS.has(base)) continue;
        let pattern = (prefix || '/').replace(/\/+/g, '/') || '/';
        if (pattern.endsWith('/') && pattern !== '/') pattern = pattern.slice(0, -1);
        results.push({ relativePath: toPosix(relative(appDir, fullPath)), convention: base, routePattern: pattern });
      }
    }
  };
  walk(appDir, '');
  return results;
}

/** pledgestack-client route-map key (mirrors `routeMapKey`). */
/** Source-directory key, route groups included (mirrors `routeDirKey` in pledgestack-client). */
export function routeDirKey(relativePath: string): string {
  const parts = relativePath.split('/');
  parts.pop();
  return `/${parts.join('/')}`;
}

/** Parallel-slot files render inside their parent layout on the server; they are not client routes. */
export function isSlotFile(relativePath: string): boolean {
  return relativePath.split('/').some((s) => s.startsWith('@'));
}

export function routeMapKey(convention: string, pattern: string): string {
  return convention === 'page' || convention === 'route' ? pattern : `${convention}:${pattern}`;
}

/** `/orders/[id]` → `/orders/:id`, `[...slug]`/`[[...slug]]` → `*slug` (pledgepack's route paths). */
export function toPledgepackPath(pattern: string): string {
  return pattern
    .split('/')
    .map((seg) => {
      const m = /^\[\[?(\.\.\.)?([^\]]+)\]\]?$/.exec(seg);
      if (!m) return seg;
      return m[1] ? `*${m[2]}` : `:${m[2]}`;
    })
    .join('/') || '/';
}

/** Reads `export const hydration = '…'` from a page source. */
export function readHydrationMode(source: string): HydrationMode | null {
  const m = /export\s+const\s+hydration\s*(?::[^=]+)?=\s*['"](full|islands|none)['"]/.exec(source);
  return m ? (m[1] as HydrationMode) : null;
}

const ISLAND_FILE_RE = /\.(?:island|sprout)\.(tsx|jsx|ts|js)$/;
const SPROUT_FILE_RE = /\.sprout\.(tsx|jsx|ts|js)$/;

/** Static import specifiers of `*.island` and `*.sprout` modules in `source`. */
export function islandImports(source: string): string[] {
  const out: string[] = [];
  const re = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+\.(?:island|sprout)(?:\.(?:tsx|jsx|ts|js))?)['"]|import\s*\(\s*['"]([^'"]+\.(?:island|sprout)(?:\.(?:tsx|jsx|ts|js))?)['"]\s*\)/g;
  for (const m of source.matchAll(re)) out.push(m[1] ?? m[2]);
  return out;
}

function resolveIsland(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), spec);
  for (const cand of ISLAND_FILE_RE.test(base) ? [base] : ['.tsx', '.jsx', '.ts', '.js'].map((e) => base + e)) {
    if (existsSync(cand)) return cand;
  }
  return null;
}

function islandName(file: string): string {
  return file.split(/[\\/]/).pop()!.replace(ISLAND_FILE_RE, '');
}

/** Stable, file-name-safe stem for a route path. */
function routeStem(path: string): string {
  if (path === '/') return 'index';
  return path.slice(1).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'route';
}

/** Specifier from a generated file to a project file (always relative, forward slashes). */
function specFrom(genFileAbs: string, targetAbs: string, keepExtension = false): string {
  let rel = toPosix(relative(dirname(genFileAbs), targetAbs));
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return keepExtension ? rel : rel.replace(/\.(tsx|ts|jsx|js)$/, '');
}

/**
 * Module the generated entries import the client runtime from: the
 * `pledgestack` meta package's client subpath, which apps depend on (same
 * target the esbuild bundle aliased `pledgestack-client` to).
 */
export const DEFAULT_CLIENT_MODULE = 'pledgestack/client';
/** Where generated sprout entries import `mountSprout` from: the sprout runtime without React. */
export const DEFAULT_SPROUT_MODULE = 'pledgestack/sprout';

const runtimeSource = (mod: string) => `// Generated by pledgestack (CONTRACT-V3 runtime entry). Do not edit.
import { initPledgeHydration } from ${JSON.stringify(mod)};

try { initPledgeHydration(); } catch (e) { console.error('[pledgestack] pledge hydration failed:', e); }
`;

// An app whose client JS is only sprouts has no React pledges to hydrate
// (sprouts grow from their own entries), so its runtime entry loads
// nothing: React reaches the browser only with a React sprout, and a page
// of vanilla sprouts loads no framework at all.
const sproutsOnlyRuntimeSource = `// Generated by pledgestack (CONTRACT-V3 runtime entry; this app's client JS is only sprouts). Do not edit.
// Sprouts grow from their own entries; a page of vanilla sprouts loads no framework.
export {};
`;

/**
 * Plans the client entries for an app. Pure apart from reading sources;
 * `writeClientEntries` puts the files on disk.
 */
export function planClientEntries(rootDir: string, appDirRel: string, opts: { defaultHydration?: HydrationMode; clientModule?: string; sproutModule?: string; render?: 'react' | 'html' } = {}): ClientEntryPlan {
  const appDir = join(rootDir, appDirRel);
  const files = scanClientRouteFiles(appDir);
  const out: ClientEntryPlan = { entries: [], pages: [], files: {} };
  const mod = JSON.stringify(opts.clientModule ?? DEFAULT_CLIENT_MODULE);
  const sproutMod = JSON.stringify(opts.sproutModule ?? DEFAULT_SPROUT_MODULE);
  const runtimeFile = `${GEN_CLIENT_DIR}/runtime.tsx`;
  const islandEntries = new Map<string, PolicyEntry>();
  const islandSources = new Map<string, string>();
  const routeEntries: PolicyEntry[] = [];
  const stems = new Set<string>();

  for (const page of files.filter((f) => f.convention === 'page' && !isSlotFile(f.relativePath)).sort((a, b) => a.routePattern.localeCompare(b.routePattern))) {
    const pageAbs = join(appDir, page.relativePath);
    const pageFile = toPosix(relative(rootDir, pageAbs));
    const path = toPledgepackPath(page.routePattern);
    const source = existsSync(pageAbs) ? readFileSync(pageAbs, 'utf-8') : '';
    // render: 'html' pages are not React trees: only their sprouts hydrate.
    const hydration = readHydrationMode(source) ?? opts.defaultHydration ?? (opts.render === 'html' ? 'islands' : 'full');
    if (opts.render === 'html' && hydration === 'full') {
      throw new Error(`${pageFile}: hydration 'full' hydrates the whole page with React, but render: 'html' pages render without React. Use 'islands' (only sprouts hydrate) or 'none'.`);
    }
    // The chain is the page's source-directory ancestors, route groups
    // included: a `(shop)` page gets `(shop)/layout.tsx`, never
    // `(marketing)/layout.tsx`, although both sit at URL `/`.
    const pageDir = routeDirKey(page.relativePath);
    const isAncestor = (d: string) => d === '/' || pageDir === d || pageDir.startsWith(`${d}/`);
    const chain = files.filter((f) => f.convention !== 'page' && !isSlotFile(f.relativePath) && isAncestor(routeDirKey(f.relativePath)));
    const ids: string[] = [];

    if (hydration === 'full') {
      let stem = routeStem(path);
      while (stems.has(stem)) stem += '_';
      stems.add(stem);
      const file = `${GEN_CLIENT_DIR}/routes/${stem}.tsx`;
      const fileAbs = join(rootDir, file);
      const imports: string[] = [];
      const map: string[] = [];
      // Imported from the outside in: a page's CSS comes after its layouts',
      // so that its own rules win.
      const depth = (f: ClientRouteFile) => f.relativePath.split('/').length;
      const outsideIn = [...chain].sort((a, b) => Number(b.convention === 'layout') - Number(a.convention === 'layout') || depth(a) - depth(b));
      [...outsideIn, page].forEach((f, i) => {
        imports.push(`import m${i} from ${JSON.stringify(specFrom(fileAbs, join(appDir, f.relativePath)))};`);
        const dir = routeDirKey(f.relativePath);
        const key = routeMapKey(f.convention, f.convention === 'page' ? f.routePattern : dir);
        const dirField = f.convention === 'page' ? `, dir: ${JSON.stringify(dir)}` : '';
        map.push(`  ${JSON.stringify(key)}: { type: ${JSON.stringify(f.convention)}, component: m${i}${dirField} },`);
      });
      out.files[file] = `// Generated by pledgestack (CONTRACT-V3 route entry for ${path}). Do not edit.
import { hydrateRouteEntry } from ${mod};
${imports.join('\n')}

hydrateRouteEntry({
${map.join('\n')}
});
`;
      const e: PolicyEntry = { id: `route:${path}`, kind: 'route', file, routes: [path] };
      routeEntries.push(e);
      ids.push(e.id);
    } else if (hydration === 'islands') {
      const sources = [pageAbs, ...chain.filter((f) => f.convention === 'layout').map((f) => join(appDir, f.relativePath))];
      const found = new Set<string>();
      for (const s of sources) {
        const src = existsSync(s) ? readFileSync(s, 'utf-8') : '';
        for (const spec of islandImports(src)) {
          const abs = resolveIsland(s, spec);
          if (abs) found.add(abs);
        }
      }
      for (const abs of [...found].sort()) {
        const name = islandName(abs);
        const id = `island:${name}`;
        const existing = islandEntries.get(id);
        const islandFile = toPosix(relative(rootDir, abs));
        if (existing) {
          if (islandSources.get(id) !== abs) {
            throw new Error(`two island files are named ${name} (${islandFile}, ${toPosix(relative(rootDir, islandSources.get(id)!))}): island names must be unique`);
          }
          existing.routes = [...new Set([...(existing.routes ?? []), path])].sort();
        } else {
          const file = `${GEN_CLIENT_DIR}/islands/${name}.tsx`;
          // The import keeps the file's extension: pledgepack's dev server
          // resolves an extensionless one as .tsx, so a *.sprout.ts file 404'd.
          out.files[file] = SPROUT_FILE_RE.test(abs)
            ? `// Generated by pledgestack (sprout entry for ${islandFile}). Do not edit.
import { mountSprout } from ${sproutMod};
import Sprout from ${JSON.stringify(specFrom(join(rootDir, file), abs, true))};

mountSprout(${JSON.stringify(name)}, Sprout);
`
            : `// Generated by pledgestack (CONTRACT-V3 island entry for ${islandFile}). Do not edit.
import { mountIsland } from ${mod};
import Island from ${JSON.stringify(specFrom(join(rootDir, file), abs, true))};

mountIsland(${JSON.stringify(name)}, Island);
`;
          islandEntries.set(id, { id, kind: 'island', file, routes: [path] });
          islandSources.set(id, abs);
        }
        ids.push(id);
      }
    }
    out.pages.push({ pageFile, path, hydration, entries: ids.length ? ['runtime', ...ids] : [] });
  }

  const anyJs = out.pages.some((p) => p.entries.length);
  if (anyJs) {
    // React's pledge hydration is needed only with whole-page (route) entries or `*.island.*` files.
    const sproutsOnly = routeEntries.length === 0 && [...islandSources.values()].every((abs) => SPROUT_FILE_RE.test(abs));
    out.files[runtimeFile] = sproutsOnly ? sproutsOnlyRuntimeSource : runtimeSource(opts.clientModule ?? DEFAULT_CLIENT_MODULE);
    out.entries.push({ id: 'runtime', kind: 'runtime', file: runtimeFile });
  }
  out.entries.push(...routeEntries, ...[...islandEntries.values()].sort((a, b) => a.id.localeCompare(b.id)));
  return out;
}

/** Replaces `<root>/.pledge/gen/client` with the plan's files. */
export function writeClientEntries(rootDir: string, plan: ClientEntryPlan): void {
  // Not emptied first: another `pledge dev` of the project may be serving them.
  const dir = join(rootDir, GEN_CLIENT_DIR);
  const wanted = new Set(Object.keys(plan.files).map((rel) => join(rootDir, rel)));
  if (existsSync(dir)) {
    for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      const abs = join(e.parentPath, e.name);
      if (!e.isDirectory() && !wanted.has(abs)) rmSync(abs, { force: true });
    }
  }
  for (const [rel, content] of Object.entries(plan.files)) writeSharedFile(join(rootDir, rel), content);
}
