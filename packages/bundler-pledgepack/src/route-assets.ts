/**
 * CONTRACT-V3 §5: turns manifest v3 into the per-page asset table the server
 * injects into HTML (ROADMAP-2 goals 101, 104, 107, 108).
 *
 * `<outDir>/__pledge__/route-assets.json` maps each page file to:
 * - `scripts` — one `<script type=module>` per entry (runtime first);
 * - `preload` — `<link rel=modulepreload>` for every other chunk of the
 *   route's static graph, dependencies first, so no chunk is discovered
 *   late (no waterfall deeper than one level);
 * - `styles` — the CSS of the page and its layouts (`style-entries.ts`);
 * every URL with its SRI hash from the manifest. A page with no entries has
 * empty lists: the server sends no script at all.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ManifestV3 } from './manifest';
import type { ClientEntryPlan } from './entries';
import type { StyleEntryPlan } from './style-entries';
import { writeSharedFile } from './dev-sessions';

/** URL prefix the server serves `<outDir>/client/*` under. */
export const CLIENT_URL_PREFIX = '/__pledge__/';
export const ROUTE_ASSETS_FILE = '__pledge__/route-assets.json';

export interface AssetRef {
  url: string;
  integrity: string;
}

export interface PageAssets {
  /** pledgepack route path. */
  path: string;
  hydration: 'full' | 'islands' | 'none';
  scripts: AssetRef[];
  preload: AssetRef[];
  styles: AssetRef[];
  /** Transferred JS for the route (CONTRACT-V3 §4 `js_transfer`). */
  js: { raw: number; gzip: number; brotli: number };
}

export interface RouteAssets {
  version: 1;
  /** Project-relative page file → assets. */
  pages: Record<string, PageAssets>;
  /** The same for answers that are not one of the pages: not-found, global-error and .mdx files. */
  documents?: Record<string, PageAssets>;
  /** Every URL the server may serve from `client/`, with its integrity (lazy chunks included). */
  integrity: Record<string, string>;
  /** CONTRACT-V3 §4 / ROADMAP-2 goal 123: import map for stable chunk hashes. */
  import_map?: {
    imports: Record<string, string>;
    integrity: Record<string, string>;
  };
}

/** `client/route-orders.3f9a1c.js` → `/__pledge__/client/route-orders.3f9a1c.js`. */
export function clientFileUrl(file: string): string {
  return CLIENT_URL_PREFIX + file.replace(/^\/+/, '');
}

/** The style entries of `style-entries.ts` after their build. */
export interface BuiltStyles extends Pick<StyleEntryPlan, 'pages' | 'documents'> {
  /** Style entry id → its files. */
  css: Record<string, string[]>;
  /** Integrity of those files and of the images and fonts they name. */
  integrity: Record<string, string>;
}

const NO_JS = { raw: 0, gzip: 0, brotli: 0 };

export function routeAssetsFromManifest(manifest: ManifestV3, plan: Pick<ClientEntryPlan, 'pages'>, styles?: BuiltStyles): RouteAssets {
  const integrity: Record<string, string> = {};
  const add = (file: string, sri: string | undefined) => {
    if (sri) integrity[clientFileUrl(file)] = sri;
  };
  for (const e of Object.values(manifest.entries ?? {})) add(e.file, e.integrity);
  for (const r of manifest.routes ?? []) for (const a of r.client_assets ?? []) add(a.file, a.integrity);
  for (const a of manifest.assets ?? []) add(a.file, a.integrity);
  for (const [f, sri] of Object.entries(manifest.lazy ?? {})) add(f, sri);

  const ref = (file: string): AssetRef => {
    const url = clientFileUrl(file);
    const sri = integrity[url];
    if (!sri) throw new Error(`manifest v3: ${file} is loaded by a route but has no integrity hash`);
    return { url, integrity: sri };
  };

  for (const [file, sri] of Object.entries(styles?.integrity ?? {})) integrity[clientFileUrl(file)] ??= sri;
  const cssOf = (ids: string[]) => [...new Set(ids.flatMap((id) => {
    if (!styles!.css[id]) throw new Error(`the stylesheets of ${id} were not built`);
    return styles!.css[id];
  }))];
  const pages: Record<string, PageAssets> = {};
  for (const page of plan.pages) {
    const route = manifest.routes.find((r) => r.path === page.path);
    const entryIds = route?.entries ?? [];
    if (page.entries.length && !route) throw new Error(`manifest v3 has no route ${page.path} for ${page.pageFile}`);
    const missing = page.entries.filter((id) => !entryIds.includes(id));
    if (missing.length) throw new Error(`manifest v3 route ${page.path} lacks entries ${missing.join(', ')}`);
    const scriptFiles = entryIds.map((id) => {
      const e = manifest.entries[id];
      if (!e) throw new Error(`manifest v3 route ${page.path} names unknown entry ${id}`);
      return e.file;
    });
    // A page that hydrates whole has all its CSS in its own entry. For the
    // others the style entries hold everything the page renders, islands
    // included, so the islands' own CSS would be the same rules again.
    const css = styles && page.hydration !== 'full' ? cssOf(styles.pages[page.pageFile] ?? []) : [...new Set(entryIds.flatMap((id) => manifest.entries[id].css ?? []))];
    pages[page.pageFile] = {
      path: page.path,
      hydration: page.hydration,
      scripts: scriptFiles.map(ref),
      preload: (route?.preload ?? []).filter((f) => !scriptFiles.includes(f)).map(ref),
      styles: css.map(ref),
      js: route?.js_transfer ?? NO_JS,
    };
  }
  if (!styles) return { version: 1, pages, integrity, import_map: manifest.import_map ?? undefined };
  const documents: Record<string, PageAssets> = {};
  for (const [file, ids] of Object.entries(styles.documents)) {
    documents[file] = { path: '', hydration: 'none', scripts: [], preload: [], styles: cssOf(ids).map(ref), js: NO_JS };
  }
  return { version: 1, pages, documents, integrity, import_map: manifest.import_map ?? undefined };
}

export function writeRouteAssets(outDirAbs: string, assets: RouteAssets): string {
  const path = join(outDirAbs, ROUTE_ASSETS_FILE);
  mkdirSync(join(outDirAbs, '__pledge__'), { recursive: true });
  writeFileSync(path, JSON.stringify(assets, null, 2) + '\n', 'utf-8');
  return path;
}

/**
 * CONTRACT-V3 §6 (ROADMAP-2 goals 113, 116): the dev twin of the route-assets
 * table. `pledge dev` writes `.pledge/dev-route-assets.json` mapping each page
 * to the generated entry files pledgepack's dev server transforms on demand
 * (`/.pledge/gen/client/…`), so dev loads the same entries as production.
 * No integrity: dev modules change on every edit.
 */
export const DEV_ROUTE_ASSETS_FILE = '.pledge/dev-route-assets.json';

export interface DevPageAssets {
  path: string;
  hydration: 'full' | 'islands' | 'none';
  /** Root-relative URLs of the page's entry modules (runtime first). */
  scripts: string[];
}

export interface DevRouteAssets {
  version: 1;
  /** pledgepack serves the React Refresh runtime (`dev.fast_refresh`). */
  fastRefresh: boolean;
  pages: Record<string, DevPageAssets>;
}

export function devRouteAssetsFromPlan(plan: Pick<ClientEntryPlan, 'pages' | 'entries'>, opts: { fastRefresh?: boolean } = {}): DevRouteAssets {
  const files = new Map(plan.entries.map((e) => [e.id, e.file]));
  const pages: Record<string, DevPageAssets> = {};
  for (const page of plan.pages) {
    pages[page.pageFile] = {
      path: page.path,
      hydration: page.hydration,
      scripts: page.entries.map((id) => {
        const file = files.get(id);
        if (!file) throw new Error(`dev entries: page ${page.pageFile} names unknown entry ${id}`);
        return `/${file}`;
      }),
    };
  }
  return { version: 1, fastRefresh: opts.fastRefresh ?? true, pages };
}

export function writeDevRouteAssets(rootDir: string, assets: DevRouteAssets): string {
  const path = join(rootDir, DEV_ROUTE_ASSETS_FILE);
  writeSharedFile(path, JSON.stringify(assets, null, 2) + '\n');
  return path;
}
