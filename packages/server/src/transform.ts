import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname, basename, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import type { PledgeConfig } from 'pledgestack-shared';
import {
  PLEDGEPACK_DEFAULT_PORT,
  fetchFromPledgepack,
  transformLocally,
  clearTransformCacheDir,
  BoundedLRUMap,
  MAX_TRANSFORM_CACHE_ENTRIES,
  stubAssetImports,
  transformMDX,
} from 'pledgestack-shared';

const TRANSFORM_CACHE = new BoundedLRUMap<string, string>(MAX_TRANSFORM_CACHE_ENTRIES);

let devOutputCount = 0;

/**
 * A stamp no other dev output has. Node caches ESM imports by URL, and two
 * recompiles can land in the same millisecond, so the clock alone is not
 * enough: the second one would keep serving the first one's code.
 */
function devStamp(): string {
  return `${Date.now()}-${devOutputCount++}`;
}

/**
 * Transforms a TypeScript/TSX file to JavaScript using PledgePack's Rust compiler (Oxc).
 *
 * In dev mode, fetches the transformed module from PledgePack's dev server (axum + Oxc),
 * which handles JSX→JS, TS type stripping, CSS transforms, and CJS interop.
 * The transformed JS is written to a temp cache file and returned as a file URL for import().
 *
 * This replaces the previous esbuild-based transformation with PledgePack's native Rust pipeline.
 */
export async function transformFile(
  sourcePath: string,
  isDev: boolean,
  pledgepackPort?: number,
  rootDir?: string,
  hostname?: string,
  render?: PledgeConfig['render'],
): Promise<string> {
  const projectRoot = rootDir ?? process.cwd();
  const ext = extname(sourcePath);

  // Handle .mdx files — compile MDX to JSX/JS
  if (ext === '.mdx') {
    return transformMDX(sourcePath, isDev, render);
  }

  if (ext !== '.ts' && ext !== '.tsx' && ext !== '.jsx' && ext !== '.mjs') {
    return pathToFileURL(sourcePath).href;
  }

  // Dev always recompiles: the file may have changed.
  const cached = isDev ? undefined : TRANSFORM_CACHE.get(sourcePath);
  if (cached) return cached;

  const port = pledgepackPort ?? PLEDGEPACK_DEFAULT_PORT;

  let transformedCode: string;

  if (isDev && port > 0) {
    transformedCode = stripBrowserHmr(
      await fetchFromPledgepack(sourcePath, port, projectRoot, hostname),
    );
  } else {
    transformedCode = await transformLocally(sourcePath, ext);
  }

  // Node cannot import CSS/asset modules — the transformed file also lives
  // in .pledge-cache/, where relative specifiers wouldn't resolve anyway.
  transformedCode = stubAssetImports(transformedCode);

  const hash = createHash('sha256').update(sourcePath).digest('hex').slice(0, 12);
  const cacheDir = join(dirname(sourcePath), '.pledge-cache');
  const outFileName = basename(sourcePath, ext) + `.${hash}.js`;
  const outPath = join(cacheDir, outFileName);

  await mkdir(cacheDir, { recursive: true });

  if (isDev) {
    const devOutPath = join(cacheDir, basename(sourcePath, ext) + `.${devStamp()}.js`);
    await writeFile(devOutPath, transformedCode, 'utf-8');
    return pathToFileURL(devOutPath).href;
  }

  await writeFile(outPath, transformedCode, 'utf-8');
  const fileUrl = pathToFileURL(outPath).href;
  TRANSFORM_CACHE.set(sourcePath, fileUrl);
  return fileUrl;
}

/**
 * Removes the browser-only HMR polyfill PledgePack's dev server prepends to
 * every transformed module. The polyfill registers `import.meta.hot`
 * callbacks on `window`, which doesn't exist when the module is imported
 * for SSR — dev mode loads these modules in Node.
 *
 * The block is dead-coded rather than deleted: replacing the guard keeps the
 * transform byte-identical in shape, and the trailing
 * `if (import.meta.hot) { import.meta.hot.accept(); }` is already a no-op in
 * Node (import.meta.hot is undefined).
 */
function stripBrowserHmr(code: string): string {
  if (!code.includes('// Pledge HMR polyfill')) return code;
  return code.replace('if (!import.meta.hot)', 'if (false)');
}

/**
 * Clears the transform cache directory.
 */
export async function clearTransformCache(dir: string): Promise<void> {
  await clearTransformCacheDir(dir);
  TRANSFORM_CACHE.clear();
}

// The compiler lives in pledgestack-shared so the bundler adapter can
// generate MDX server entries without loading the server (ROADMAP-2 goal 109).
export { compileMDX } from 'pledgestack-shared';
