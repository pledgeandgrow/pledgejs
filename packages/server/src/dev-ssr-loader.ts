/**
 * Dev SSR module loading (ROADMAP-2 goals 113 and 116).
 *
 * `pledge dev` renders pages in Node from source. Before this, only the route
 * module itself was transformed (written to `.pledge-cache/` next to it), so a
 * page importing a local component (`./components/Counter`) failed to load in
 * dev, and the cache files ended up in pledgepack's policy graph.
 *
 * Now a Node module hook (`module.register`) transforms every project file
 * (`.ts`, `.tsx`, `.jsx`, `.mts`) with esbuild as Node imports it, resolves
 * extensionless relative imports and `index` files, and stubs CSS and asset
 * imports. Each module keeps one identity per generation: the route module is
 * imported as `file:///…/page.tsx?v=<generation>` and every project-local
 * import inherits the same `v`, so a file change (`bumpDevSsrGeneration`)
 * reloads the whole local graph while `node_modules` (React, pledgestack)
 * stay shared. Old generations stay in memory until the dev server restarts.
 */
import { createRequire, register } from 'node:module';
import { sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The hooks module, registered from a `data:` URL so it works from bundled
 * builds. Plain JavaScript; `initialize` receives `{ root, esbuildUrl, jsxImportSource }`.
 * `jsxImportSource` (`pledgestack/html` for `render: 'html'` apps) applies to
 * every file except sprouts (`*.sprout.tsx`, React); a file's own
 * `@jsxImportSource` pragma always wins (esbuild reads it).
 */
export const DEV_SSR_HOOKS_SOURCE = String.raw`
import { realpathSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
let roots = [];
let esbuild = null;
let esbuildUrl = '';
let jsxImportSource;
export async function initialize(data) {
  roots = [data.root];
  // Node resolves file: URLs to their real path, so a project under a
  // symlinked directory (macOS /var -> /private/var, a Windows junction) is
  // imported from the real location: accept every spelling of the root.
  // The ESM resolver uses the JavaScript realpath, which keeps Windows 8.3
  // short names (RUNNER~1); the native one expands them.
  const dir = fileURLToPath(data.root);
  for (const resolveReal of [realpathSync, realpathSync.native]) {
    try {
      let real = pathToFileURL(resolveReal(dir)).href;
      if (!real.endsWith('/')) real += '/';
      if (!roots.includes(real)) roots.push(real);
    } catch {}
  }
  esbuildUrl = data.esbuildUrl;
  jsxImportSource = data.jsxImportSource || undefined;
}
const EXTS = ['.tsx', '.ts', '.jsx', '.mts', '.js', '.mjs'];
const TRANSFORM = /\.(tsx|ts|jsx|mts)$/;
const ASSET = /\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp4|webm|mp3|wav)$/;
const strip = (u) => u.split('?')[0].split('#')[0];
const isLocal = (u) => roots.some((r) => u.startsWith(r)) && !u.includes('/node_modules/');
async function isFile(u) {
  try { return (await stat(fileURLToPath(u))).isFile(); } catch { return false; }
}
export async function resolve(specifier, context, next) {
  const parent = context.parentURL;
  const relative = specifier.startsWith('./') || specifier.startsWith('../');
  if (parent && relative && isLocal(strip(parent))) {
    const v = new URL(parent).searchParams.get('v');
    const base = strip(new URL(specifier, strip(parent)).href);
    const candidates = [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => base + '/index' + e)];
    for (const c of candidates) {
      if (await isFile(c)) {
        const u = new URL(c);
        if (v !== null) u.searchParams.set('v', v);
        return { url: u.href, shortCircuit: true };
      }
    }
  }
  return next(specifier, context);
}
export async function load(url, context, next) {
  const clean = strip(url);
  if (clean.startsWith('file:') && isLocal(clean)) {
    if (ASSET.test(clean)) {
      const source = /\.module\.(css|scss|sass|less)$/.test(clean)
        ? 'export default new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k : undefined) });'
        : 'export default "";';
      return { format: 'module', source, shortCircuit: true };
    }
    if (TRANSFORM.test(clean)) {
      if (!esbuild) {
        const mod = await import(esbuildUrl);
        esbuild = typeof mod.transform === 'function' ? mod : mod.default;
      }
      const file = fileURLToPath(clean);
      const src = await readFile(file, 'utf8');
      const loader = clean.endsWith('.tsx') ? 'tsx' : clean.endsWith('.jsx') ? 'jsx' : 'ts';
      const out = await esbuild.transform(src, {
        loader, format: 'esm', jsx: 'automatic', target: 'node20',
        jsxImportSource: /\.sprout\.[jt]sx?$/.test(clean) ? 'react' : jsxImportSource,
        sourcemap: 'inline', sourcefile: file, logLevel: 'silent',
      });
      return { format: 'module', source: out.code, shortCircuit: true };
    }
  }
  return next(url, context);
}
`;

let state: { generation: number } | null = null;
let unavailable = false;

/** Registers the hooks once per process. False when Node or esbuild cannot. */
export function installDevSsrLoader(rootDir: string, opts: { jsxImportSource?: string } = {}): boolean {
  if (state) return true;
  if (unavailable || typeof register !== 'function') return false;
  try {
    const req = createRequire(import.meta.url);
    const esbuildUrl = pathToFileURL(req.resolve('esbuild')).href;
    const root = pathToFileURL(rootDir.endsWith(sep) ? rootDir : rootDir + sep).href;
    register(`data:text/javascript,${encodeURIComponent(DEV_SSR_HOOKS_SOURCE)}`, { data: { root, esbuildUrl, jsxImportSource: opts.jsxImportSource ?? '' } });
    state = { generation: 0 };
    return true;
  } catch {
    unavailable = true;
    return false;
  }
}

/** Starts a new module generation: the next import reloads every local module. */
export function bumpDevSsrGeneration(): void {
  if (state) state.generation++;
}

/** The URL to import a project file at under the current generation. */
export function devSsrModuleUrl(filePath: string): string {
  return `${pathToFileURL(filePath).href}?v=${state?.generation ?? 0}`;
}

/** True once the hooks are registered. */
export function devSsrLoaderActive(): boolean {
  return state !== null;
}
