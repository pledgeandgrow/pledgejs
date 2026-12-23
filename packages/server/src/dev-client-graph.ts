/**
 * Which project files the dev server may send to the browser.
 *
 * `pledge dev` proxies module requests to PledgePack's dev server, which
 * transforms any file it is asked for. Without a check, API routes, database
 * helpers and server-only pages were readable at their source path. The rule
 * is production's: a module ships only when a client entry reaches it.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import { loadDevRouteAssets } from './route-assets-fs';

type GraphConfig = Pick<PledgeConfig, 'rootDir' | 'alias'> & Partial<Pick<PledgeConfig, 'publicDir'>>;

const SCRIPT_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.mts', '.cts', '.mdx', '.md'];
const SCRIPT_RE = /\.(?:tsx?|jsx?|[mc][jt]s|mdx?)$/i;
/** Modules that never run in a browser, whatever imports them. */
const SERVER_FILE_RE = /(?:^|\/)(?:route|middleware|instrumentation)\.[a-z]+$|\.server\.[a-z]+$|^pledge\.config\.[a-z]+$/i;
const IMPORT_RE = /(?:\b(?:import|export)\b[^'"`;]*?\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"\n]+)\1/g;

/**
 * The existing project script a module URL names (relative, `/`-separated),
 * however it is spelled: percent-encoded, in another case, through `/@fs/`,
 * without its extension. Null for packages, generated files and public assets.
 */
function projectSourceFile(config: GraphConfig, pathname: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(pathname).replace(/\\/g, '/');
  } catch {
    return null;
  }
  const root = resolve(config.rootDir);
  let asked: string;
  if (path.startsWith('/@fs/')) {
    const abs = path.slice('/@fs/'.length);
    asked = resolve(/^[A-Za-z]:/.test(abs) ? abs : `/${abs}`);
  } else {
    const rel = path.replace(/^\/+/, '');
    if (resolveFile(resolve(root, config.publicDir ?? 'public', rel))) return null;
    asked = resolve(root, rel);
  }
  const found = resolveFile(asked);
  if (!found) return null;
  const real = relative(realpathSync.native(root), realpathSync.native(found));
  if (real.startsWith('..') || isAbsolute(real)) return null;
  const file = real.split(sep).join('/');
  if (/(?:^|\/)node_modules\//i.test(file) || /^\.pledge[-/]/i.test(file)) return null;
  return SCRIPT_RE.test(file) ? file : null;
}

/** Whether `pathname` names a file the bundler serves: a source or asset below the root, or one in `public/`. */
export function isProjectFile(config: GraphConfig, pathname: string): boolean {
  let rel: string;
  try {
    rel = decodeURIComponent(pathname).replace(/\\/g, '/').replace(/^\/+/, '');
  } catch {
    return false;
  }
  const root = resolve(config.rootDir);
  return [join(root, config.publicDir ?? 'public'), root].some((dir) => {
    const found = resolveFile(resolve(dir, rel));
    return found !== null && found.startsWith(dir + sep);
  });
}

function resolveFile(base: string): string | null {
  const isFile = (p: string) => existsSync(p) && statSync(p).isFile();
  if (isFile(base)) return base;
  for (const ext of SCRIPT_EXTENSIONS) if (isFile(base + ext)) return base + ext;
  // `./x.js` written for `./x.ts`.
  const stem = base.replace(/\.[mc]?jsx?$/, '');
  if (stem !== base) for (const ext of SCRIPT_EXTENSIONS) if (isFile(stem + ext)) return stem + ext;
  for (const ext of SCRIPT_EXTENSIONS) if (isFile(join(base, `index${ext}`))) return join(base, `index${ext}`);
  return null;
}

/** `config.alias` plus tsconfig/jsconfig `paths`, as prefix → absolute targets. */
export function projectAliases(config: GraphConfig): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [from, to] of Object.entries(config.alias ?? {})) out.push([from.replace(/\*$/, ''), resolve(config.rootDir, to.replace(/\*$/, ''))]);
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    try {
      const text = readFileSync(join(config.rootDir, name), 'utf-8').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1');
      const options = (JSON.parse(text) as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } }).compilerOptions;
      const base = resolve(config.rootDir, options?.baseUrl ?? '.');
      for (const [from, targets] of Object.entries(options?.paths ?? {})) {
        for (const to of targets) out.push([from.replace(/\*$/, ''), resolve(base, to.replace(/\*$/, ''))]);
      }
    } catch {
      // No such file, or one this reader cannot parse: relative imports still resolve.
    }
  }
  return out;
}

/**
 * Project files reachable from the dev client entries, or null when that is
 * unknown: no entry table (another bundler), or a module that picks its
 * imports by pattern.
 */
export function devClientFiles(config: GraphConfig): Set<string> | null {
  const root = resolve(config.rootDir);
  let scripts: string[];
  try {
    const table = loadDevRouteAssets(config);
    if (!table) return null;
    scripts = Object.values(table.pages).flatMap((p) => p.scripts);
  } catch {
    return null;
  }
  const aliases = projectAliases(config);
  const seen = new Set<string>();
  const queue = [...new Set(scripts)].map((s) => join(root, s));
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!SCRIPT_RE.test(file)) continue;
    let source: string;
    try {
      source = readFileSync(file, 'utf-8');
    } catch {
      continue;
    }
    if (source.includes('import.meta.glob')) return null;
    for (const m of source.matchAll(IMPORT_RE)) {
      const spec = m[2].replace(/[?#].*$/, '');
      const bases: string[] = [];
      if (spec.startsWith('.')) bases.push(resolve(dirname(file), spec));
      else {
        if (spec.startsWith('/')) bases.push(join(root, spec));
        for (const [from, to] of aliases) if (from && spec.startsWith(from)) bases.push(join(to, spec.slice(from.length)));
      }
      for (const base of bases) {
        const target = resolveFile(base);
        if (target && target.startsWith(root + sep) && !target.includes(`${sep}node_modules${sep}`)) queue.push(target);
      }
    }
  }
  return new Set([...seen].map((f) => relative(root, f).split(sep).join('/')));
}

/** Reused between requests: a page load asks for many modules at once. */
let cached: { root: string; at: number; files: Set<string> | null } | undefined;
const CACHE_MS = 1000;

/**
 * The project file behind `pathname` when it must not reach the browser, or
 * null when the request is fine to forward.
 */
export function devServerOnlySource(config: GraphConfig, pathname: string): string | null {
  const file = projectSourceFile(config, pathname);
  if (!file) return null;
  if (SERVER_FILE_RE.test(file)) return file;
  const allowed = (files: Set<string> | null) => files === null || files.has(file);
  if (cached && cached.root === config.rootDir && Date.now() - cached.at < CACHE_MS && allowed(cached.files)) return null;
  // Not in the known set: an import may have just been added, so look again.
  cached = { root: config.rootDir, at: Date.now(), files: devClientFiles(config) };
  return allowed(cached.files) ? null : file;
}
