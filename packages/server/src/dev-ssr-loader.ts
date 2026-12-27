/**
 * Dev SSR module loading (ROADMAP-2 goals 113 and 116).
 *
 * `pledge dev` renders pages in Node from source. Before this, only the route
 * module itself was transformed (written to `.pledge-cache/` next to it), so a
 * page importing a local component (`./components/Counter`) failed to load in
 * dev, and the cache files ended up in pledgepack's policy graph.
 *
 * Now a Node module hook (`module.register`) transforms every project file
 * (`.ts`, `.tsx`, `.jsx`, `.mts`) as Node imports it, resolves
 * extensionless relative imports and `index` files, and stubs CSS and asset
 * imports. Each module keeps one identity per generation: the route module is
 * imported as `file:///…/page.tsx?v=<generation>` and every project-local
 * import inherits the same `v`, so a file change (`bumpDevSsrGeneration`)
 * reloads the whole local graph while `node_modules` (React, pledgestack)
 * stay shared. Old generations stay in memory until the dev server restarts.
 *
 * The transform is pledgepack's (ROADMAP-2 goal 109): the hook fetches each
 * file from the dev server's `/__pledge_ssr/<path>` endpoint, the same
 * TypeScript/JSX transform as the build with a Node target. esbuild is no
 * longer a dependency of `pledgestack`; it is used only when no pledgepack
 * dev server is given (the `vite` bundler) and the app has it installed.
 */
import { createRequire, register } from 'node:module';
import { sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectAliases } from './dev-client-graph';

/**
 * The hooks module, registered from a `data:` URL so it works from bundled
 * builds. Plain JavaScript; `initialize` receives
 * `{ root, ssrUrl, token, esbuildUrl, jsxImportSource }`: `ssrUrl` is
 * pledgepack's endpoint (preferred), `esbuildUrl` the fallback ('' when
 * neither is there the hook is not installed). `jsxImportSource`
 * (`pledgestack/html` for `render: 'html'` apps) applies to every file except
 * sprouts (`*.sprout.tsx`, React); a file's own `@jsxImportSource` pragma
 * always wins.
 */
export const DEV_SSR_HOOKS_SOURCE = String.raw`
import { realpathSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
let roots = [];
let esbuild = null;
let esbuildUrl = '';
let ssrUrl = '';
let token = '';
let jsxImportSource;
let aliases = [];
export async function initialize(data) {
  roots = [data.root];
  aliases = data.aliases || [];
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
  esbuildUrl = data.esbuildUrl || '';
  ssrUrl = data.ssrUrl || '';
  token = data.token || '';
  jsxImportSource = data.jsxImportSource || undefined;
}
// pledgepack may still be starting when the first page renders: retry a
// refused connection for up to 30 s, then report it.
async function fetchSsr(url) {
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      return await fetch(url, { headers: token ? { 'x-pledge-token': token } : {} });
    } catch (e) {
      if (Date.now() > deadline) throw new Error('pledge dev: the pledgepack dev server did not answer at ' + url + ': ' + (e && e.message));
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
async function transformWithPledgepack(clean, jsx) {
  const root = roots.find((r) => clean.startsWith(r));
  const rel = decodeURIComponent(clean.slice(root.length)).split('/').map(encodeURIComponent).join('/');
  const res = await fetchSsr(ssrUrl + rel + (jsx ? '?jsx=' + jsx : ''));
  const text = await res.text();
  // A pledgepack without the endpoint (before 0.6) answers with its SPA page.
  if (res.ok && !/javascript/.test(res.headers.get('content-type') || '')) return null;
  if (!res.ok) throw new Error(text || ('pledgepack could not transform ' + fileURLToPath(clean) + ' (' + res.status + ')'));
  return text;
}
const EXTS = ['.tsx', '.ts', '.jsx', '.mts', '.js', '.mjs'];
const CONFIG = /\/pledge\.config\.m?ts$/;
const TRANSFORM = /\.(tsx|ts|jsx|mts)$/;
const ASSET = /\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp4|webm|mp3|wav)$/;
const strip = (u) => u.split('?')[0].split('#')[0];
const isLocal = (u) => roots.some((r) => u.startsWith(r)) && !u.includes('/node_modules/');
async function isFile(u) {
  try { return (await stat(fileURLToPath(u))).isFile(); } catch { return false; }
}
// '@/components/Button' -> the file it stands for, as the build resolves it.
function aliased(specifier) {
  const out = [];
  for (const [from, to] of aliases) {
    if (specifier === from) out.push(to);
    else if (from.endsWith('/') && specifier.startsWith(from)) {
      out.push(to.replace(/\/$/, '') + '/' + specifier.slice(from.length).split('/').map(encodeURIComponent).join('/'));
    }
  }
  return out;
}
export async function resolve(specifier, context, next) {
  const parent = context.parentURL;
  if (parent && isLocal(strip(parent))) {
    const relative = specifier.startsWith('./') || specifier.startsWith('../');
    const v = new URL(parent).searchParams.get('v');
    const bases = relative ? [strip(new URL(specifier, strip(parent)).href)] : aliased(specifier);
    const candidates = bases.flatMap((base) => [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => base + '/index' + e)]);
    for (const c of candidates) {
      if ((relative || isLocal(c)) && await isFile(c)) {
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
  // The stylesheets and images of packages too: Node cannot load them.
  if (clean.startsWith('file:') && ASSET.test(clean)) {
    const source = /\.module\.(css|scss|sass|less)$/.test(clean)
      ? 'export default new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k : undefined) });'
      : 'export default "";';
    return { format: 'module', source, shortCircuit: true };
  }
  if (clean.startsWith('file:') && isLocal(clean)) {
    // pledgepack hands out no config file, so that no browser gets one. This
    // is the server loading its own settings: Node strips the types itself.
    if (CONFIG.test(clean) && roots.some((r) => clean.startsWith(r) && !clean.slice(r.length).includes('/'))) {
      if (process.features.typescript) return next(url, { ...context, format: 'module-typescript' });
      if (typeof nodeModule.stripTypeScriptTypes === 'function') {
        return { format: 'module', source: nodeModule.stripTypeScriptTypes(await readFile(fileURLToPath(clean), 'utf8')), shortCircuit: true };
      }
      if (!esbuildUrl) throw new Error('pledge dev: server code cannot import pledge.config.ts on Node ' + process.versions.node + '. Move the settings you share to a file of their own (such as app/site.ts) and import it from both, or update to Node 22.13 or later.');
    }
    if (TRANSFORM.test(clean)) {
      const jsx = /\.sprout\.[jt]sx?$/.test(clean) ? 'react' : jsxImportSource;
      if (ssrUrl && !CONFIG.test(clean)) {
        const code = await transformWithPledgepack(clean, jsx);
        if (code !== null) return { format: 'module', source: code, shortCircuit: true };
        ssrUrl = '';
        if (!esbuildUrl) throw new Error('pledge dev: this pledgepack has no /__pledge_ssr/ endpoint. Update pledgepack to 0.6 or later, or install esbuild in the app.');
      }
      if (!esbuild) {
        const mod = await import(esbuildUrl);
        esbuild = typeof mod.transform === 'function' ? mod : mod.default;
      }
      const file = fileURLToPath(clean);
      const src = await readFile(file, 'utf8');
      const loader = clean.endsWith('.tsx') ? 'tsx' : clean.endsWith('.jsx') ? 'jsx' : 'ts';
      const out = await esbuild.transform(src, {
        loader, format: 'esm', jsx: 'automatic', target: 'node20',
        jsxImportSource: jsx,
        sourcemap: 'inline', sourcefile: file, logLevel: 'silent',
      });
      return { format: 'module', source: out.code, shortCircuit: true };
    }
  }
  return next(url, context);
}
`;

let state: { generations: Map<string, number> } | null = null;
let unavailable = false;

export interface DevSsrLoaderOptions {
  /** `config.alias`; the app's tsconfig `paths` are added to it. */
  alias?: Record<string, string>;
  jsxImportSource?: string;
  /** The pledgepack dev server: modules are transformed by its `/__pledge_ssr/` endpoint. */
  transformServer?: { port: number; hostname?: string };
}

/** esbuild's entry, from pledgestack's own install or else the app's; '' when neither has it. */
function findEsbuild(rootDir: string): string {
  for (const from of [import.meta.url, pathToFileURL(rootDir.endsWith(sep) ? rootDir + 'package.json' : rootDir + sep + 'package.json').href]) {
    try {
      return pathToFileURL(createRequire(from).resolve('esbuild')).href;
    } catch {
      // not installed there
    }
  }
  return '';
}

/** Aliases for the hooks, the most specific first: `[prefix, file: URL]`. */
export function devAliases(rootDir: string, alias?: Record<string, string>): Array<[string, string]> {
  return projectAliases({ rootDir, alias })
    .filter(([from]) => from !== '')
    .sort((a, b) => b[0].length - a[0].length)
    .map(([from, to]) => [from, pathToFileURL(to).href]);
}

/**
 * Registers the hooks once per process. False when Node cannot, or when there
 * is neither a pledgepack dev server nor an installed esbuild to transform with.
 */
export function installDevSsrLoader(rootDir: string, opts: DevSsrLoaderOptions = {}): boolean {
  if (state) return true;
  if (unavailable || typeof register !== 'function') return false;
  try {
    const server = opts.transformServer;
    const host = server?.hostname && server.hostname !== '0.0.0.0' && server.hostname !== '::' ? server.hostname : '127.0.0.1';
    const ssrUrl = server ? `http://${host.includes(':') ? `[${host}]` : host}:${server.port}/__pledge_ssr/` : '';
    // esbuild stays the fallback for a pledgepack older than the endpoint.
    const esbuildUrl = findEsbuild(rootDir);
    if (!ssrUrl && !esbuildUrl) {
      unavailable = true;
      return false;
    }
    const root = pathToFileURL(rootDir.endsWith(sep) ? rootDir : rootDir + sep).href;
    const token = process.env.PLEDGEPACK_DEV_TOKEN ?? '';
    register(`data:text/javascript,${encodeURIComponent(DEV_SSR_HOOKS_SOURCE)}`, { data: { root, ssrUrl, token, esbuildUrl, jsxImportSource: opts.jsxImportSource ?? '', aliases: devAliases(rootDir, opts.alias) } });
    state = { generations: new Map() };
    return true;
  } catch {
    unavailable = true;
    return false;
  }
}

/** Starts a new module generation: the next import reloads every local module. */
export function bumpDevSsrGeneration(): void {
  if (state) {
    for (const [path] of state.generations) {
      state.generations.set(path, (state.generations.get(path) ?? 0) + 1);
    }
  }
}

/** Bumps the generation for one file only: only that module is re-imported on next load. */
export function bumpDevSsrGenerationFor(filePath: string): void {
  if (!state) return;
  const key = filePath;
  state.generations.set(key, (state.generations.get(key) ?? 0) + 1);
}

/** The URL to import a project file at under the current generation. */
export function devSsrModuleUrl(filePath: string): string {
  const gen = state?.generations.get(filePath) ?? 0;
  return `${pathToFileURL(filePath).href}?v=${gen}`;
}

/** True once the hooks are registered. */
export function devSsrLoaderActive(): boolean {
  return state !== null;
}
