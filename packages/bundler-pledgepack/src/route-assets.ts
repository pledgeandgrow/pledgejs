/**
 * CONTRACT-V3 §5: turns manifest v3 into the per-page asset table the server
 * injects into HTML (ROADMAP-2 goals 101, 104, 107, 108).
 *
 * `<outDir>/__pledge__/route-assets.json` maps each page file to:
 * - `scripts` — one `<script type=module>` per entry (runtime first);
 * - `preload` — `<link rel=modulepreload>` for every other chunk of the
 *   route's static graph, dependencies first, so no chunk is discovered
 *   late (no waterfall deeper than one level);
 * - `styles` — the entries' CSS;
 * every URL with its SRI hash from the manifest. A page with no entries has
 * empty lists: the server sends no script at all.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ManifestV3 } from './manifest';
import type { ClientEntryPlan } from './entries';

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
  /** Every URL the server may serve from `client/`, with its integrity (lazy chunks included). */
  integrity: Record<string, string>;
}

/** `client/route-orders.3f9a1c.js` → `/__pledge__/client/route-orders.3f9a1c.js`. */
export function clientFileUrl(file: string): string {
  return CLIENT_URL_PREFIX + file.replace(/^\/+/, '');
}

export function routeAssetsFromManifest(manifest: ManifestV3, plan: Pick<ClientEntryPlan, 'pages'>): RouteAssets {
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
    const css = [...new Set(entryIds.flatMap((id) => manifest.entries[id].css ?? []))];
    pages[page.pageFile] = {
      path: page.path,
      hydration: page.hydration,
      scripts: scriptFiles.map(ref),
      preload: (route?.preload ?? []).filter((f) => !scriptFiles.includes(f)).map(ref),
      styles: css.map(ref),
      js: route?.js_transfer ?? { raw: 0, gzip: 0, brotli: 0 },
    };
  }
  return { version: 1, pages, integrity };
}

export function writeRouteAssets(outDirAbs: string, assets: RouteAssets): string {
  const path = join(outDirAbs, ROUTE_ASSETS_FILE);
  mkdirSync(join(outDirAbs, '__pledge__'), { recursive: true });
  writeFileSync(path, JSON.stringify(assets, null, 2) + '\n', 'utf-8');
  return path;
}
