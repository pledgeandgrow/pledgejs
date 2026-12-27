/**
 * A PledgeJS app as Vercel wants it: the Build Output API, version 3
 * (`.vercel/output`). `pledge deploy --target vercel` uploads that folder, and
 * `pledge build` writes it when it runs on Vercel, so a push deploys too.
 *
 * - `functions/__pledge.func`: the server of `pledge start` (vercel-function.ts),
 *   with the build output and the app's packages. It answers every address that
 *   is no file.
 * - `static`: the browser code and the files of `public/`, from Vercel's CDN.
 *
 * An app that needs no server gets the static site only.
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { applySecurityHeaders, publicCacheControl, rateLimitStorePolicy } from 'pledgestack-server';
import { writeVercelOutput } from 'pledgestack-deploy';
import type { PledgeConfig } from 'pledgestack-shared';
import { serverParts } from './deploy-static';
import { DOCKERIGNORE, writableFolders } from './docker';

const FUNCTION = '__pledge';
/** Vercel's limit for the files of a function, unpacked. */
const MAX_BYTES = 250 * 1024 * 1024;
/** Vercel takes a limited number of routing rules. */
const MAX_CDN_FILES = 2000;
/** Needed to build an app, not to serve it. */
const BUILD_ONLY = new Set(['pledgepack', 'create-pledge-app', 'tailwindcss', '@tailwindcss/postcss', 'postcss', 'autoprefixer', 'typescript', 'eslint', 'vite', 'esbuild']);

interface Pkg { name?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string>; os?: string[]; cpu?: string[]; libc?: string[] }
const readPkg = (dir: string): Pkg => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Pkg;

/** The folder `import 'name'` finds from `from`, as Node looks for it. */
function findPackage(name: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (basename(dir) !== 'node_modules' && existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dirname(dir) === dir) return null;
  }
}

/** Whether a package with a compiled part runs on Vercel (Linux, x64, glibc). */
function runsOnVercel(pkg: Pkg): boolean {
  const allows = (list: string[] | undefined, value: string) => !list || (list.includes(value) || (list.every((v) => v.startsWith('!')) && !list.includes(`!${value}`)));
  return allows(pkg.os, 'linux') && allows(pkg.cpu, 'x64') && allows(pkg.libc, 'glibc');
}

/**
 * Copies the packages the app runs with into `<to>/node_modules`. Each package
 * finds the same versions there as here: a second version of a package goes
 * below the one that asks for it.
 */
export function copyPackages(rootDir: string, to: string): { count: number; foreign: string[]; missing: string[] } {
  const placed = new Map<string, string>(); // folder below `to` → the folder it was copied from
  const foreign = new Set<string>();
  const missing = new Set<string>();
  const lookUp = (name: string, at: string): string | undefined => {
    for (let dir = at; ; dir = dirname(dir)) {
      const found = placed.get(join(dir, 'node_modules', name));
      if (found) return found;
      if (dir === to || dirname(dir) === dir) return undefined;
    }
  };
  const queue: Array<{ from: string; at: string }> = [{ from: realpathSync(rootDir), at: to }];
  while (queue.length) {
    const { from, at } = queue.shift()!;
    const pkg = readPkg(from);
    const required = { ...(pkg.peerDependencies ?? {}), ...(pkg.dependencies ?? {}) };
    for (const name of new Set([...Object.keys(required), ...Object.keys(pkg.optionalDependencies ?? {})])) {
      if (BUILD_ONLY.has(name) || name.startsWith('@types/')) continue;
      const source = findPackage(name, from);
      if (!source) {
        if (pkg.dependencies?.[name] && !pkg.optionalDependencies?.[name]) missing.add(name);
        continue;
      }
      if (!runsOnVercel(readPkg(source))) {
        foreign.add(name);
        continue;
      }
      if (lookUp(name, at) === source) continue;
      const top = join(to, 'node_modules', name);
      const target = placed.has(top) ? join(at, 'node_modules', name) : top;
      placed.set(target, source);
      queue.push({ from: source, at: target });
    }
  }
  for (const [target, source] of placed) {
    cpSync(source, target, {
      recursive: true,
      dereference: true,
      filter: (file) => {
        const inside = relative(source, file);
        return inside === '' || (!inside.split(sep).some((part) => part === 'node_modules' || part === '.git') && !/\.(?:map|d\.[cm]?ts)$/.test(file));
      },
    });
  }
  return { count: placed.size, foreign: [...foreign], missing: [...missing] };
}

/** The app's own files: as in the Docker image, plus the build output. No `.env` file: secrets are set on Vercel. */
function copyApp(config: PledgeConfig, to: string, skip: string[]): void {
  const never = new Set([...DOCKERIGNORE.split('\n').filter((l) => l && !l.includes('*')), config.outDir, '.vercel', '.netlify', '.github', '.next', 'dist', ...skip]);
  for (const name of readdirSync(config.rootDir)) {
    if (never.has(name) || /^\.env/.test(name) || /\.(?:md|pem|key|p12|pfx|sqlite3?|db|log)$/i.test(name)) continue;
    const source = join(config.rootDir, name);
    if (lstatSync(source).isSymbolicLink() && statSync(source).isDirectory()) continue;
    cpSync(source, join(to, name), { recursive: true, filter: (file) => !/(?:^|[\\/])(?:node_modules|\.git|\.env[^\\/]*)$/.test(file) });
  }
  cpSync(join(config.rootDir, config.outDir), join(to, config.outDir), {
    recursive: true,
    filter: (file) => !/^(?:static|client-static|dev-.*|cache|gen)(?:$|[\\/])/.test(relative(join(config.rootDir, config.outDir), file)) && !file.endsWith('.map'),
  });
}

/** The variables the app reads: the framework's secret, and what its `.env.example` lists. */
function variables(rootDir: string): string[] {
  const example = join(rootDir, '.env.example');
  const listed = existsSync(example) ? [...readFileSync(example, 'utf8').matchAll(/^#?[ \t]*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]) : [];
  return [...new Set(['PLEDGE_SECRET', ...listed])];
}

function sizeOf(dir: string): number {
  return (readdirSync(dir, { recursive: true, withFileTypes: true })).reduce((sum, e) => sum + (e.isFile() ? statSync(join(e.parentPath, e.name)).size : 0), 0);
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface VercelOutput { server: boolean; warnings: string[] }

/**
 * Writes `.vercel/output` from a finished build. Throws when the app cannot
 * work there; `force` publishes the static pages alone instead of a server.
 */
export async function buildVercelOutput(config: PledgeConfig, options: { staticOnly?: boolean } = {}): Promise<VercelOutput> {
  const parts = await serverParts(config);
  if (options.staticOnly || (parts.length === 0 && !config.geoRestriction)) {
    writeVercelOutput(config);
    return { server: false, warnings: [] };
  }
  const warnings: string[] = [];
  const sockets = parts.filter((p) => /: \/ws\//.test(p));
  if (sockets.length) throw new Error(`Vercel Functions keep no WebSocket open, and this app has some:\n${sockets.map((s) => `    ${s}`).join('\n')}\n  Host it with \`pledge deploy init --target docker\` (or node, render, fly, helm).`);
  const policy = rateLimitStorePolicy(config);
  if (policy.level === 'error') throw new Error(policy.message);
  if (typeof config.rateLimit === 'object' && !config.rateLimit.store?.shared) warnings.push('rate limits count per function instance: set rateLimit.store to a shared store (sqlRateLimitStore works with the app\'s own Postgres)');
  const unset = variables(config.rootDir).filter((name) => process.env.VERCEL !== '1' || !process.env[name]);
  if (unset.length) warnings.push(`${process.env.VERCEL === '1' ? 'not set on Vercel' : 'to set on Vercel, as .env files are not uploaded'} (project settings, Environment Variables): ${unset.join(', ')}`);
  const folders = writableFolders(config.capabilities);
  if (folders.length) warnings.push(`the app may write in ${folders.join(', ')}, and Vercel keeps no files: use a hosted database and file storage`);

  const output = join(config.rootDir, '.vercel', 'output');
  rmSync(output, { recursive: true, force: true });
  const func = join(output, 'functions', `${FUNCTION}.func`);
  mkdirSync(func, { recursive: true });
  copyApp(config, func, folders.map((f) => f.replace(/^\.\//, '').split('/')[0]));
  const { foreign, missing } = copyPackages(config.rootDir, func);
  if (missing.length) throw new Error(`These packages of the app are not installed: ${missing.join(', ')}`);
  if (foreign.some((name) => name.startsWith('@img/sharp')) && !existsSync(join(func, 'node_modules', '@img', 'sharp-linux-x64'))) {
    rmSync(join(func, 'node_modules', 'sharp'), { recursive: true, force: true });
    warnings.push('images are sent as they are, not resized: the image library installed here is not the one for Linux. Deploy from a Git push, or build on Linux');
  }
  const { name: _name, ...pkg } = readPkg(config.rootDir) as Pkg & Record<string, unknown>;
  writeFileSync(join(func, 'package.json'), JSON.stringify({ ...pkg, type: 'module' }, null, 2));
  writeFileSync(join(func, 'index.mjs'), `import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVercelHandler } from './node_modules/pledgestack/dist/vercel-function.js';

const root = dirname(fileURLToPath(import.meta.url));
process.chdir(root);
export default await createVercelHandler(root);
`);
  writeFileSync(join(func, '.vc-config.json'), JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true }, null, 2));
  const bytes = sizeOf(func);
  if (bytes > MAX_BYTES) throw new Error(`The function would be ${Math.round(bytes / 1024 / 1024)} MB; Vercel allows 250 MB. Move packages that only the build needs to devDependencies.`);

  // What `pledge start` sends before any of the app's code runs may come from
  // the CDN. With geoRestriction even files are refused, so there the function answers.
  const files = join(output, 'static');
  mkdirSync(files, { recursive: true });
  const rules: Array<Record<string, unknown>> = [];
  if (!config.geoRestriction) {
    const secured = applySecurityHeaders({}, config, true, {});
    const byCache = new Map<string, string[]>();
    const take = (from: string, prefix: string, keep: (file: string) => boolean) => {
      if (!existsSync(from)) return;
      for (const entry of readdirSync(from, { recursive: true, withFileTypes: true })) {
        const file = relative(from, join(entry.parentPath, entry.name)).replace(/\\/g, '/');
        // What does not fit in the list of rules is the server's to send.
        if (!entry.isFile() || !keep(file) || file.length > 500 || [...byCache.values()].flat().length >= MAX_CDN_FILES) continue;
        cpSync(join(from, file), join(files, prefix, file));
        const cache = publicCacheControl(file);
        byCache.set(cache, [...(byCache.get(cache) ?? []), encodeURI(`${prefix}${file}`)]);
      }
    };
    take(join(config.rootDir, config.outDir, 'client'), '__pledge__/client/', (f) => ['.js', '.css'].includes(extname(f)));
    // Pages and SVG images get headers of their own, from the server.
    take(join(config.rootDir, config.outDir, 'public'), '', (f) => !['.html', '.htm', '.svg', '.xml', ''].includes(extname(f).toLowerCase()) && !f.startsWith('.'));
    // Each rule names its files, so none of these headers reaches an answer of the server.
    for (const [cache, names] of byCache) {
      for (let list = names; list.length; ) {
        let n = 0;
        for (let length = 0; n < list.length && length < 3000; n++) length += list[n].length * 2;
        rules.push({ src: `^/(?:${list.slice(0, n).map(escape).join('|')})$`, headers: { ...secured, 'Cache-Control': cache }, continue: true });
        list = list.slice(n);
      }
    }
  }
  writeFileSync(join(output, 'config.json'), JSON.stringify({
    version: 3,
    routes: [...rules, { handle: 'filesystem' }, { src: '/.*', dest: `/${FUNCTION}` }],
  }, null, 2));
  return { server: true, warnings };
}

export function describeVercelOutput(result: VercelOutput): void {
  console.log(`  ✓ Vercel output: ${result.server ? 'a server function and files for the CDN' : 'static files, no server'}`);
  for (const warning of result.warnings) console.warn(`  ⚠ ${warning}`);
}
