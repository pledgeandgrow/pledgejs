import { join, dirname, basename, extname, relative } from 'node:path';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { compileMDX } from './mdx';
import type { PledgeConfig } from './config';

export const PLEDGEPACK_DEFAULT_PORT = 3001;

/**
 * A bounded LRU map. JS Map iteration follows insertion order, so we evict
 * the oldest entries from the front when the size exceeds `maxEntries`.
 *
 * Used by transform caches across all bundler adapters and the server's
 * transform pipeline. The dev-mode cache keys include `Date.now()` (one
 * entry per transform), so without bounding, long dev sessions leak
 * memory and disk files in `.pledge-cache/`.
 */
export class BoundedLRUMap<K, V> {
  private map = new Map<K, V>();
  readonly maxEntries: number;

  constructor(maxEntries: number) {
    this.maxEntries = maxEntries;
  }

  get(key: K): V | undefined {
    const value = this.map.get(key);
    if (value !== undefined) {
      // Move to end (most recently used)
      this.map.delete(key);
      this.map.set(key, value);
    }
    return value;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    }
    this.map.set(key, value);
    this.enforceLimit();
  }

  has(key: K): boolean {
    return this.map.has(key);
  }

  delete(key: K): boolean {
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }

  keys(): IterableIterator<K> {
    return this.map.keys();
  }

  values(): IterableIterator<V> {
    return this.map.values();
  }

  entries(): IterableIterator<[K, V]> {
    return this.map.entries();
  }

  [Symbol.iterator](): IterableIterator<[K, V]> {
    return this.map[Symbol.iterator]();
  }

  private enforceLimit(): void {
    if (this.map.size <= this.maxEntries) return;
    const toEvict = this.map.size - this.maxEntries;
    let count = 0;
    for (const key of this.map.keys()) {
      if (count >= toEvict) break;
      this.map.delete(key);
      count++;
    }
  }
}

/** Default cap for transform caches — 1000 entries is ~enough for a large project. */
export const MAX_TRANSFORM_CACHE_ENTRIES = 1000;

/**
 * Fetches the Oxc-transformed module from PledgePack's Rust dev server.
 *
 * PledgePack's dev server (axum) handles:
 *   - TSX/TS → JS via Oxc (Rust-based, faster than esbuild)
 *   - JSX automatic runtime (react)
 *   - CSS transforms via Lightning CSS
 *   - CJS → ESM interop for node_modules
 *   - Import rewriting for bare specifiers
 *
 * @param sourcePath  Absolute path to the source file.
 * @param port        Port the PledgePack dev server is listening on.
 * @param rootDir     Project root (for computing the relative path). Defaults to cwd.
 * @param hostname     Hostname the dev server was started with. Defaults to 'localhost'.
 *                     Must match the `--host` value — if the server binds to 0.0.0.0 or
 *                     a LAN IP, fetching via 'localhost' will fail.
 */
export async function fetchFromPledgepack(
  sourcePath: string,
  port: number,
  rootDir?: string,
  hostname?: string,
): Promise<string> {
  const projectRoot = rootDir ?? process.cwd();
  const host = hostname ?? 'localhost';
  const relPath = relative(projectRoot, sourcePath).replace(/\\/g, '/');

  // Encode per segment: a file named "my page#1.tsx" would otherwise have its
  // "#..." parsed as a URL fragment and fetch the wrong module.
  const url = `http://${host}:${port}/${relPath.split('/').map(encodeURIComponent).join('/')}`;
  // PLEDGEPACK_DEV_TOKEN is set by the bundler adapter when it spawns the dev
  // server; PledgePack then requires X-Pledge-Token on every request.
  const devToken = process.env.PLEDGEPACK_DEV_TOKEN;
  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: the local dev server (host/port from the bundler adapter); path segments are encodeURIComponent-ed
  const response = await fetch(url, {
    headers: devToken ? { 'X-Pledge-Token': devToken } : undefined,
  });

  if (!response.ok) {
    throw new Error(`PledgePack transform failed for ${relPath}: ${response.status} ${response.statusText}`);
  }

  return await response.text();
}

/**
 * Fallback local transform using esbuild.
 * Used when PledgePack dev server is not available (e.g., production build without pledgepackPort).
 */
export async function transformLocally(sourcePath: string, ext: string): Promise<string> {
  const sourceCode = await readFile(sourcePath, 'utf-8');

  if (ext === '.mjs') {
    return sourceCode;
  }

  const { transform } = await import('esbuild');
  const loader = ext === '.tsx' ? 'tsx' : ext === '.jsx' ? 'jsx' : 'ts';
  const result = await transform(sourceCode, {
    loader,
    target: 'es2022',
    format: 'esm',
    sourcemap: 'inline',
    jsx: 'automatic',
    jsxImportSource: 'react',
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  });
  return result.code;
}

/**
 * Matches import specifiers for assets that Node.js cannot import natively
 * (stylesheets, images, fonts, media, documents, wasm, …).
 */
const ASSET_SPECIFIER_RE =
  /\.(css|s[ac]ss|less|styl|stylus|pcss|postcss|png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|woff2?|ttf|otf|eot|mp4|webm|mov|mp3|wav|ogg|flac|aac|pdf|txt|md|csv|xml|wasm)(\?[^'"]*)?$/i;

export function isAssetSpecifier(specifier: string): boolean {
  return ASSET_SPECIFIER_RE.test(specifier);
}

/**
 * Value a stubbed asset import resolves to. CSS-module imports get a Proxy
 * that maps every class name to itself; other assets get the specifier so
 * `import logo from './logo.png'` yields a usable path string.
 */
function assetStubExpression(specifier: string): string {
  if (/\.module\.(css|s[ac]ss|less|styl|stylus)(\?[^'"]*)?$/i.test(specifier)) {
    return `new Proxy({}, { get: (_t, p) => (typeof p === 'string' ? p : undefined) })`;
  }
  return JSON.stringify(specifier);
}

/**
 * Rewrites asset imports in transformed output so the module is importable
 * by Node during SSR. Transformed files are written to `.pledge-cache/` —
 * relative asset specifiers would resolve against the wrong directory, and
 * Node cannot load `.css`/image modules at all. The real CSS is still
 * delivered to the browser via the bundled `client.css` entry.
 */
export function stubAssetImports(code: string): string {
  let out = code;

  // `import './globals.css'` — side-effect import.
  out = out.replace(
    /\bimport\s+(['"])([^'"]+)\1\s*;?/g,
    (m, _q: string, spec: string) =>
      isAssetSpecifier(spec) ? `import 'data:text/javascript,';` : m,
  );

  // `import styles from './x.module.css'` — default binding.
  out = out.replace(
    /\bimport\s+([A-Za-z_$][\w$]*)\s*,?\s*from\s+(['"])([^'"]+)\2\s*;?/g,
    (m, name: string, _q: string, spec: string) =>
      isAssetSpecifier(spec) ? `const ${name} = ${assetStubExpression(spec)};` : m,
  );

  // `import * as ns from './x.svg'`
  out = out.replace(
    /\bimport\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s+(['"])([^'"]+)\2\s*;?/g,
    (m, name: string, _q: string, spec: string) =>
      isAssetSpecifier(spec)
        ? `const ${name} = { default: ${assetStubExpression(spec)} };`
        : m,
  );

  // `import { a, b as c } from './x.css'`
  out = out.replace(
    /\bimport\s*\{([^}]*)\}\s*from\s+(['"])([^'"]+)\2\s*;?/g,
    (m, names: string, _q: string, spec: string) => {
      if (!isAssetSpecifier(spec)) return m;
      return names
        .split(',')
        .map((n) => `const ${n.trim().split(/\s+as\s+/).pop()!.trim()} = undefined;`)
        .join(' ');
    },
  );

  // `export { x } from './x.css'` / `export * from './x.css'`
  out = out.replace(
    /\bexport\s+[^;]*?from\s+(['"])([^'"]+)\1\s*;?/g,
    (m, _q: string, spec: string) => (isAssetSpecifier(spec) ? '' : m),
  );

  // `await import('./x.css')` — dynamic import.
  out = out.replace(
    /\bimport\(\s*(['"])([^'"]+)\1\s*\)/g,
    (m, _q: string, spec: string) =>
      isAssetSpecifier(spec)
        ? `Promise.resolve({ default: ${assetStubExpression(spec)} })`
        : m,
  );

  return out;
}

/**
 * Generates the `<script type="importmap">` tag injected into dev-mode HTML.
 *
 * Dev serves the app as unbundled ESM (pledgepack transforms modules on
 * demand), so every bare specifier the browser sees must resolve through an
 * import map — mirroring what pledgepack's own dev shell emits: React from
 * esm.sh (its `/node_modules/` CJS interop has no named exports and no
 * `process` shim), the PledgeStack client runtime from the bundled
 * `pledgestack` package via `/node_modules/`.
 *
 * React is pinned to the version installed in the app so the hydration graph
 * matches what SSR rendered with.
 */
export function devImportMapScript(versions?: {
  react?: string;
  reactDom?: string;
  reactRefresh?: string;
}, devTools?: DevToolsTags, pledgeDeps?: readonly string[]): string {
  const react = versions?.react ? `react@${versions.react}` : 'react';
  const reactDom = versions?.reactDom ? `react-dom@${versions.reactDom}` : 'react-dom';
  // With pledgepack's dev tooling, React's development builds: Fast Refresh
  // needs them (production react-dom has no refresh hooks and the production
  // react-refresh runtime refuses to run).
  const dev = devTools ? '?dev' : '';
  const map = {
    imports: {
      react: `https://esm.sh/${react}${dev}`,
      'react/jsx-runtime': `https://esm.sh/${react}/jsx-runtime${dev}`,
      'react/jsx-dev-runtime': `https://esm.sh/${react}/jsx-dev-runtime${dev}`,
      'react-dom': `https://esm.sh/${reactDom}${dev}`,
      'react-dom/client': `https://esm.sh/${reactDom}/client${dev}`,
      'react-server-dom-webpack/client': 'https://esm.sh/react-server-dom-webpack/client',
      'pledgestack-client': '/node_modules/pledgestack/dist/client.js',
      'pledgestack/client': '/node_modules/pledgestack/dist/client.js',
      ...(devTools?.fastRefresh
        ? { 'react-refresh/runtime': `https://esm.sh/${versions?.reactRefresh ? `react-refresh@${versions.reactRefresh}` : 'react-refresh'}/runtime${dev}` }
        : {}),
    } as Record<string, string>,
  };
  // pledgepack >= handoff 5 pre-bundles React's CommonJS packages into
  // `node_modules/.pledge-deps/` and rewrites its modules to import them
  // there (CONTRACT-NOTES "§8 handoff binary 5"). Every module must then
  // share that one React: map the bare specifiers to the same files, and
  // load what is not pre-bundled (react-dom) from esm.sh with React
  // external, so it resolves `react` through this map too.
  if (pledgeDeps?.includes('react.js')) {
    const DEPS = '/node_modules/.pledge-deps/';
    const PREBUNDLED: Record<string, string> = {
      'react.js': 'react',
      'react_jsx-runtime.js': 'react/jsx-runtime',
      'react_jsx-dev-runtime.js': 'react/jsx-dev-runtime',
      'react-refresh_runtime.js': 'react-refresh/runtime',
    };
    for (const [file, spec] of Object.entries(PREBUNDLED)) {
      if (pledgeDeps.includes(file)) map.imports[spec] = DEPS + file;
    }
    const ext = dev ? '?dev&external=react' : '?external=react';
    map.imports['react-dom'] = `https://esm.sh/${reactDom}${ext}`;
    map.imports['react-dom/client'] = `https://esm.sh/${reactDom}/client${ext}`;
    map.imports['react-server-dom-webpack/client'] = 'https://esm.sh/react-server-dom-webpack/client?external=react,react-dom';
  }
  // Bundled deps (react-refresh, config defaults) evaluate `process.env` /
  // `process.cwd()` at module top level — shim the pieces the browser lacks
  // before any module in the graph executes.
  const shim =
    `<script>window.process=window.process||{env:{NODE_ENV:"development"},cwd:function(){return"/"},browser:true};</script>`;
  // Escape `</` so the JSON can never prematurely close the script tag.
  const importMap = `${shim}<script type="importmap">${JSON.stringify(map).replace(/</g, '\\u003c')}</script>`;
  if (!devTools) return importMap;
  // CONTRACT-V3 §6 dev tooling, after the import map (a module script before
  // it would freeze module resolution): the React Refresh runtime first, so it
  // hooks React before react-dom loads; then pledgejs's overlay; then
  // pledgepack's HMR client (classic script, deferred).
  const tags = [
    devTools.fastRefresh ? '<script type="module" src="/__pledge_refresh_runtime.js"></script>' : '',
    '<script type="module" src="/__pledge__/dev-overlay.js"></script>',
    '<script defer src="/__pledge_hmr_client.js"></script>',
  ];
  return importMap + tags.join('');
}

/**
 * Generates the production `<script type="importmap">` tag from pledgepack's
 * manifest v3 `import_map` (CONTRACT-V3 §4, ROADMAP-2 goal 123).
 *
 * The import map maps `@pp-chunk/<name>` specifiers to the hashed client
 * chunk URLs, each with its SRI integrity. Editing one shared module changes
 * only that chunk's file name and the import map — every importer keeps its
 * hash. Must be rendered before any module script or modulepreload in the
 * page's `<head>`.
 */
export function prodImportMapScript(
  importMap: { imports: Record<string, string>; integrity: Record<string, string> } | undefined,
  cspNonce?: string,
): string {
  if (!importMap || Object.keys(importMap.imports).length === 0) return '';
  const nonceAttr = cspNonce ? ` nonce="${cspNonce}"` : '';
  // Escape `</` so the JSON can never prematurely close the script tag.
  const mapJson = JSON.stringify(importMap).replace(/</g, '\\u003c');
  return `<script type="importmap"${nonceAttr}>${mapJson}</script>`;
}

/** pledgepack dev tooling injected next to the dev import map (CONTRACT-V3 §6). */
export interface DevToolsTags {
  /** `dev.fast_refresh`: load pledgepack's React Refresh runtime. */
  fastRefresh: boolean;
}

/**
 * Clears the transform cache directory.
 */
export async function clearTransformCacheDir(dir: string): Promise<void> {
  const cacheDir = join(dir, '.pledge-cache');
  try {
    await rm(cacheDir, { recursive: true, force: true });
  } catch {
    // Ignore errors
  }
}

let devOutputCount = 0;

/**
 * Writes transformed code to the cache directory and returns a file:// URL.
 *
 * In dev the URL is new on every call, even within one millisecond: Node
 * caches ESM imports by URL, so a reused one keeps serving the old code.
 */
export async function writeTransformedCode(
  sourcePath: string,
  transformedCode: string,
  isDev: boolean,
  cache?: Map<string, string>,
): Promise<string> {
  const ext = extname(sourcePath);
  const hash = createHash('sha256').update(sourcePath).digest('hex').slice(0, 12);
  const cacheDir = join(dirname(sourcePath), '.pledge-cache');
  await mkdir(cacheDir, { recursive: true });

  if (isDev) {
    const devOutPath = join(cacheDir, basename(sourcePath, ext) + `.${Date.now()}-${devOutputCount++}.js`);
    await writeFile(devOutPath, transformedCode, 'utf-8');
    return pathToFileURL(devOutPath).href;
  }

  const outFileName = basename(sourcePath, ext) + `.${hash}.js`;
  const outPath = join(cacheDir, outFileName);
  await writeFile(outPath, transformedCode, 'utf-8');
  const fileUrl = pathToFileURL(outPath).href;
  if (cache) cache.set(sourcePath, fileUrl);
  return fileUrl;
}

let mdxBuilds = 0;

/**
 * Compiles an .mdx file and returns the module's file URL. In dev every
 * compile has a name of its own: Node caches imports by URL, so one name
 * would keep serving the first version after an edit.
 */
export async function transformMDX(sourcePath: string, isDev: boolean, render?: PledgeConfig['render']): Promise<string> {
  const code = compileMDX(await readFile(sourcePath, 'utf-8'), basename(sourcePath, '.mdx'), render);
  const stamp = isDev ? `dev.${Date.now()}-${mdxBuilds++}` : createHash('sha256').update(code).digest('hex').slice(0, 8);
  const cacheDir = join(dirname(sourcePath), '.pledge-cache', 'mdx');
  await mkdir(cacheDir, { recursive: true });
  const outPath = join(cacheDir, `${basename(sourcePath, '.mdx')}.${stamp}.js`);
  await writeFile(outPath, code, 'utf-8');
  return pathToFileURL(outPath).href;
}
