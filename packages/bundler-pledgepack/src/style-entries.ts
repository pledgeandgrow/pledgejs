/**
 * The stylesheets of every page, 404 page and error page, built by pledgepack
 * as files of their own.
 *
 * The client build only sees what hydrates, so the CSS of a page that ships no
 * JavaScript, and of the layouts around islands, would never leave the server
 * bundle. Each route file that imports CSS (directly or through what it
 * renders) gets a generated entry with only those imports. The script such an
 * entry compiles to is never sent; its CSS is linked by the pages. One file
 * per layout means the shared styles are downloaded once.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { routeDirKey, type ClientEntryPlan, type PolicyEntry } from './entries';

const GEN_STYLES_DIR = '.pledge-cache/styles-src';

export interface StyleEntryPlan {
  entries: PolicyEntry[];
  /** Generated file path (project-relative) → contents. */
  files: Record<string, string>;
  /** Page file → style entry ids, outermost layout first. Pages that hydrate whole are left out: their own entry has their CSS. */
  pages: Record<string, string[]>;
  /** The same for documents that are not pages of the plan: not-found, global-error and .mdx pages. */
  documents: Record<string, string[]>;
}

const toPosix = (p: string) => p.split(/[\\/]/).join('/');
const CODE = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.mdx'];
const ROUTE_FILE = /^(page|layout|template|loading|error|not-found|global-error|default)\.(tsx|ts|jsx|js|mdx)$/;
const COMMENTS = /\/\*[\s\S]*?\*\/|(^|[^:'"`\\])\/\/[^\n]*/g;
const IMPORTS = /(?:^|[\n;}])\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s*)?(['"])([^'"\n]+)\1|\bimport\s*\(\s*(['"])([^'"\n]+)\3\s*\)/g;

/** What a source file imports, in order; type-only imports are left out. */
export function importSpecifiers(source: string): string[] {
  return [...source.replace(COMMENTS, '$1').matchAll(IMPORTS)].map((m) => m[2] ?? m[4]);
}

function asFile(base: string): string | null {
  const isFile = (p: string) => existsSync(p) && statSync(p).isFile();
  if (isFile(base)) return base;
  for (const ext of CODE) if (isFile(base + ext)) return base + ext;
  // TypeScript's `./x.js` for `./x.ts`.
  if (/\.jsx?$/.test(base)) for (const ext of ['.tsx', '.ts']) if (isFile(base.replace(/\.jsx?$/, ext))) return base.replace(/\.jsx?$/, ext);
  for (const ext of CODE) if (isFile(join(base, `index${ext}`))) return join(base, `index${ext}`);
  return null;
}

/** Whether what `exports` gives for a subpath is a stylesheet, under every condition. */
function exportsStyle(exports: unknown, subpath: string): boolean {
  const targets = (value: unknown): string[] => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(targets) : []);
  const isStyle = (value: unknown) => {
    const files = targets(value).filter((t) => !/\.d\.[cm]?ts$/.test(t));
    return files.length > 0 && files.every((t) => t.endsWith('.css'));
  };
  const map = exports && typeof exports === 'object' && !Array.isArray(exports) && Object.keys(exports).some((k) => k.startsWith('.')) ? (exports as Record<string, unknown>) : { '.': exports };
  if (subpath in map) return isStyle(map[subpath]);
  // The longest pattern wins, like in Node.
  const key = Object.keys(map).sort((a, b) => b.indexOf('*') - a.indexOf('*')).find((k) => {
    const [before, after] = k.split('*');
    return after !== undefined && subpath.length >= k.length && subpath.startsWith(before) && subpath.endsWith(after);
  });
  return key !== undefined && isStyle(map[key]);
}

/** Whether a package specifier without a .css ending stands for a stylesheet (`swiper/css`). */
function isPackageStyle(spec: string, from: string): boolean {
  const [, name, rest] = /^((?:@[^/]+\/)?[^/@:.][^/:]*)(\/.*)?$/.exec(spec) ?? [];
  if (!name) return false;
  for (let dir = dirname(from); ; dir = dirname(dir)) {
    const file = join(dir, 'node_modules', name, 'package.json');
    if (existsSync(file)) {
      try {
        const pkg = JSON.parse(readFileSync(file, 'utf-8')) as { exports?: unknown; main?: unknown };
        return pkg.exports != null ? exportsStyle(pkg.exports, `.${rest ?? ''}`) : !rest && typeof pkg.main === 'string' && pkg.main.endsWith('.css');
      } catch {
        return false;
      }
    }
    if (dirname(dir) === dir) return false;
  }
}

/** Every stylesheet a module reaches: absolute paths, or package specifiers as written. */
function stylesOf(file: string, alias: Array<[string, string]>, seen: Set<string>, out: Set<string>): void {
  if (seen.has(file)) return;
  seen.add(file);
  for (const spec of importSpecifiers(readFileSync(file, 'utf-8'))) {
    const hit = alias.find(([name]) => spec === name || spec.startsWith(`${name}/`));
    const base = spec.startsWith('.') ? resolve(dirname(file), spec) : hit ? join(hit[1], spec.slice(hit[0].length)) : null;
    if (/\.css$/.test(spec) || (!base && isPackageStyle(spec, file))) out.add(base ?? spec);
    else if (base) {
      const next = asFile(base);
      // Packages are not followed: Node could not render one that imports CSS.
      if (next && CODE.some((e) => next.endsWith(e)) && !/[\\/]node_modules[\\/]/.test(next)) stylesOf(next, alias, seen, out);
    }
  }
}

interface RouteFile {
  /** Absolute path. */
  abs: string;
  /** Project-relative, forward slashes. */
  file: string;
  /** Source directory below the app dir (`/(shop)/cart`). */
  dir: string;
  kind: string;
}

function routeFiles(rootDir: string, appDir: string): RouteFile[] {
  const out: RouteFile[] = [];
  const visit = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && e.name !== 'node_modules') visit(abs);
      } else {
        const kind = ROUTE_FILE.exec(e.name)?.[1];
        if (kind) out.push({ abs, file: toPosix(relative(rootDir, abs)), dir: routeDirKey(toPosix(relative(appDir, abs))), kind });
      }
    }
  };
  if (existsSync(appDir)) visit(appDir);
  return out;
}

const depth = (dir: string) => (dir === '/' ? 0 : dir.split('/').length - 1);
const holds = (outer: string, inner: string) => outer === '/' || inner === outer || inner.startsWith(`${outer}/`);
/** Around the page first, so that a page's own rules win over its layouts'. */
const ORDER = ['layout', 'template', 'default', 'loading', 'error', 'not-found'];

export function planStyleEntries(rootDir: string, appDirRel: string, plan: Pick<ClientEntryPlan, 'pages'>, aliasMap: Record<string, string> = {}): StyleEntryPlan {
  const appDir = join(rootDir, appDirRel);
  const alias = Object.entries(aliasMap).filter(([name]) => name !== '').sort((a, b) => b[0].length - a[0].length);
  const files = routeFiles(rootDir, appDir);
  const layouts = files.filter((f) => f.kind === 'layout').sort((a, b) => depth(a.dir) - depth(b.dir));
  const reached = new Map<string, Set<string>>();
  const stylesIn = (f: RouteFile) => {
    let set = reached.get(f.abs);
    if (!set) stylesOf(f.abs, alias, new Set(), (set = new Set()));
    reached.set(f.abs, set);
    return set;
  };

  const out: StyleEntryPlan = { entries: [], files: {}, pages: {}, documents: {} };
  const ids = new Map<string, string | null>();
  /** The entry with what `f` adds to its layouts; null when that is nothing. */
  const entryOf = (f: RouteFile): string | null => {
    const known = ids.get(f.abs);
    if (known !== undefined) return known;
    const around = layouts.filter((l) => l.abs !== f.abs && holds(l.dir, f.dir));
    const own = [...stylesIn(f)].filter((css) => !around.some((l) => stylesIn(l).has(css)));
    let id: string | null = null;
    if (own.length > 0) {
      const name = f.file.slice(toPosix(appDirRel).replace(/\/+$/, '').length + 1).replace(/\.\w+$/, '').replace(/[^A-Za-z0-9_-]+/g, '_');
      let gen = `${GEN_STYLES_DIR}/${name}.ts`;
      for (let n = 2; gen in out.files; n++) gen = `${GEN_STYLES_DIR}/${name}_${n}.ts`;
      const from = dirname(join(rootDir, gen));
      const lines = own.map((css) => `import ${JSON.stringify(css.includes(':') || css.startsWith('/') ? toPosix(relative(from, css)) : css)};`);
      out.files[gen] = `// Generated by pledgestack (stylesheets of ${f.file}; the script is never sent). Do not edit.\n${lines.join('\n')}\n`;
      id = `styles:${f.file}`;
      // `island` without routes: built, but counted in no route's JavaScript.
      out.entries.push({ id, kind: 'island', file: gen });
    }
    ids.set(f.abs, id);
    return id;
  };

  const slotsOf = (dir: string) => files.filter((f) => {
    const at = f.dir.split('/').findIndex((s) => s.startsWith('@'));
    return at > 0 && holds(f.dir.split('/').slice(0, at).join('/') || '/', dir);
  });
  const isSlot = (f: RouteFile) => f.dir.split('/').some((s) => s.startsWith('@'));
  const styles = (f: RouteFile, withStates: boolean): string[] => {
    const chain = files
      .filter((x) => !isSlot(x) && holds(x.dir, f.dir) && ORDER.includes(x.kind) && x.abs !== f.abs && (withStates || x.kind === 'layout' || x.kind === 'template'))
      .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || depth(a.dir) - depth(b.dir));
    const all = [...chain, ...slotsOf(f.dir), f].map(entryOf).filter((id): id is string => id !== null);
    return [...new Set(all)];
  };

  const modes = new Map(plan.pages.map((p) => [p.pageFile, p.hydration]));
  for (const f of files) {
    if (isSlot(f) || modes.get(f.file) === 'full') continue;
    if (f.kind === 'page') (modes.has(f.file) ? out.pages : out.documents)[f.file] = styles(f, true);
    else if (f.kind === 'not-found' || f.kind === 'global-error') out.documents[f.file] = styles(f, false);
  }
  return out;
}

/** Replaces the generated style entries with the plan's. */
export function writeStyleEntries(rootDir: string, plan: Pick<StyleEntryPlan, 'files'>): void {
  rmSync(join(rootDir, GEN_STYLES_DIR), { recursive: true, force: true });
  mkdirSync(join(rootDir, GEN_STYLES_DIR), { recursive: true });
  for (const [rel, content] of Object.entries(plan.files)) writeFileSync(join(rootDir, rel), content, 'utf-8');
}
