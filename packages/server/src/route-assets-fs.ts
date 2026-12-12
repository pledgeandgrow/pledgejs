/**
 * Node-only half of route-assets: loading the build's table and reading
 * client chunks from disk. Kept apart so edge bundles never pull in node:fs.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import { CLIENT_CHUNK_PREFIX, parseDevRouteAssets, parseRouteAssets, type DevRouteAssets, type RouteAssets } from './route-assets';

let cache: { path: string; mtime: number; size: number; assets: RouteAssets } | null = null;

export function routeAssetsPath(config: Pick<PledgeConfig, 'rootDir' | 'outDir'>): string {
  return join(config.rootDir, config.outDir, '__pledge__', 'route-assets.json');
}

/** Loads the build's route assets (null when the build predates CONTRACT-V3). Throws on a corrupt file. */
export function loadRouteAssets(config: Pick<PledgeConfig, 'rootDir' | 'outDir'>): RouteAssets | null {
  const path = routeAssetsPath(config);
  if (!existsSync(path)) return null;
  const st = statSync(path);
  const mtime = st.mtimeMs;
  const size = st.size;
  if (cache?.path === path && cache.mtime === mtime && cache.size === size) return cache.assets;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (err) {
    throw new Error(`route-assets.json: unreadable (${err instanceof Error ? err.message : String(err)})`);
  }
  const assets = parseRouteAssets(raw);
  cache = { path, mtime, size, assets };
  return assets;
}

export const DEV_ROUTE_ASSETS_REL = '.pledge/dev-route-assets.json';

/**
 * Loads the table `pledge dev` writes for pledgepack's dev server (CONTRACT-V3
 * §6). Null when absent (another bundler, or an older pledgepack). Read fresh
 * on every handler context, so a restart of the dev server's entries is
 * picked up after the next file change.
 */
export function loadDevRouteAssets(config: Pick<PledgeConfig, 'rootDir'>): DevRouteAssets | null {
  const path = join(config.rootDir, DEV_ROUTE_ASSETS_REL);
  if (!existsSync(path)) return null;
  return parseDevRouteAssets(JSON.parse(readFileSync(path, 'utf-8')));
}

/**
 * Serves `/__pledge__/client/<file>` from `<outDir>/client/`. Only URLs in the
 * manifest's integrity table are served; `.br` / `.gz` siblings are used when
 * the client accepts them. Returns null when the URL is not a client chunk.
 */
export async function readClientChunk(
  config: Pick<PledgeConfig, 'rootDir' | 'outDir'>,
  assets: RouteAssets,
  urlPath: string,
  acceptEncoding = '',
): Promise<{ body: Buffer; headers: Record<string, string> } | null> {
  if (!urlPath.startsWith(CLIENT_CHUNK_PREFIX) || !(urlPath in assets.integrity)) return null;
  const base = resolve(config.rootDir, config.outDir, 'client');
  const file = resolve(base, urlPath.slice(CLIENT_CHUNK_PREFIX.length));
  if (!file.startsWith(base + sep)) return null;
  const type = file.endsWith('.css') ? 'text/css; charset=utf-8' : file.endsWith('.js') ? 'application/javascript; charset=utf-8' : 'application/octet-stream';
  const headers: Record<string, string> = {
    'Content-Type': type,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    Vary: 'Accept-Encoding',
  };
  for (const [enc, ext] of [['br', '.br'], ['gzip', '.gz']] as const) {
    if (new RegExp(`\\b${enc}\\b`).test(acceptEncoding) && existsSync(file + ext)) {
      return { body: await readFile(file + ext), headers: { ...headers, 'Content-Encoding': enc } };
    }
  }
  if (!existsSync(file)) return null;
  return { body: await readFile(file), headers };
}
