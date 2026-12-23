/**
 * The app's global stylesheets, compiled with the Tailwind this package
 * ships — the app does not have to install it.
 *
 * - Every CSS file that uses Tailwind is written, finished, to
 *   `.pledge-cache/css/<same path>`. PledgePack uses that text instead of the
 *   source (`css.precompiledDir`), so chunks, hashes and the manifest are
 *   those of the real stylesheet.
 * - `pledge dev` also serves the root layout's CSS as `client.css`: a page
 *   without client JavaScript has nothing else to load it.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import type { AcceptedPlugin } from 'postcss';
import { PRECOMPILED_CSS_DIR, type PledgeConfig } from 'pledgestack-shared';

type StyleConfig = Pick<PledgeConfig, 'rootDir' | 'appDir' | 'outDir' | 'tailwind'>;

/** At-rules only the Tailwind compiler understands. */
const USES_TAILWIND = /@import\s+(?:url\(\s*)?['"]tailwindcss|@tailwind\s|@theme\b|@apply\s|@utility\s|@reference\s|@custom-variant\s|@variant\s|@plugin\s|@source\s/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'target']);

export function usesTailwind(css: string): boolean {
  return USES_TAILWIND.test(css.replace(/\/\*[\s\S]*?\*\//g, ''));
}

async function cssFiles(root: string, outDir: string): Promise<string[]> {
  const out: string[] = [];
  const skip = resolve(root, outDir);
  const visit = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && !SKIPPED_DIRS.has(e.name) && path !== skip) await visit(path);
      } else if (e.isFile() && e.name.endsWith('.css')) out.push(path);
    }
  };
  await visit(root);
  return out.sort();
}

/** `@import "tailwindcss…"` as the files of the Tailwind this package depends on. */
function pinTailwindImports(css: string): string {
  const home = dirname(createRequire(import.meta.url).resolve('tailwindcss/package.json')).split(sep).join('/');
  return css.replace(/(@(?:import|reference)\s+)(['"])tailwindcss(?:\/([\w./-]+?))?(?:\.css)?\2/g, (_all, at: string, q: string, sub?: string) => `${at}${q}${home}/${sub ?? 'index'}.css${q}`);
}

/**
 * Tailwind looks for class names in every file Git does not ignore. Earlier
 * builds are not sources: a second build of the same app would differ.
 */
function withoutBuildOutput(css: string, file: string, rootDir: string): string {
  if (!/@import\s+(?:url\(\s*)?['"]tailwindcss|@tailwind\s/.test(css)) return css;
  const root = relative(dirname(file), rootDir).split(sep).join('/') || '.';
  return `${css}\n${['.pledge', '.pledge-*'].map((dir) => `@source not "${root}/${dir}/**";`).join('\n')}\n`;
}

/** Runs one stylesheet through Tailwind and Autoprefixer. */
export async function compileCss(css: string, file: string, rootDir: string): Promise<string> {
  const [{ default: postcss }, { default: tailwind }, { default: autoprefixer }] = await Promise.all([
    import('postcss'),
    import('@tailwindcss/postcss'),
    import('autoprefixer'),
  ]);
  // `optimize: false`: PledgePack minifies.
  const plugins = [tailwind({ base: rootDir, optimize: false }), autoprefixer] as AcceptedPlugin[];
  return (await postcss(plugins).process(pinTailwindImports(withoutBuildOutput(css, file, rootDir)), { from: file, map: false })).css;
}

async function writeIfChanged(file: string, text: string): Promise<void> {
  if (existsSync(file) && (await readFile(file, 'utf-8')) === text) return;
  await mkdir(dirname(file), { recursive: true });
  // Renamed into place: PledgePack never reads a half-written file.
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, file);
}

/** Compiles every project stylesheet that uses Tailwind. Returns their paths, relative to the project. */
export async function precompileStyles(config: StyleConfig): Promise<string[]> {
  const dir = join(config.rootDir, PRECOMPILED_CSS_DIR);
  const done: string[] = [];
  if (config.tailwind) {
    for (const file of await cssFiles(config.rootDir, config.outDir)) {
      const css = await readFile(file, 'utf-8');
      if (!usesTailwind(css)) continue;
      const rel = relative(config.rootDir, file).split(sep).join('/');
      try {
        await writeIfChanged(join(dir, rel), await compileCss(css, file, config.rootDir));
      } catch (err) {
        throw new Error(`Tailwind could not compile ${rel}: ${err instanceof Error ? err.message : err}`, { cause: err });
      }
      done.push(rel);
    }
  }
  // A file that no longer uses Tailwind goes back to its own text.
  if (existsSync(dir)) {
    for (const file of await cssFiles(dir, '.none')) {
      if (!done.includes(relative(dir, file).split(sep).join('/'))) await rm(file, { force: true });
    }
  }
  return done;
}

/** The stylesheets every page has: what the root layout imports, or app/globals.css. */
async function rootStyles(config: StyleConfig): Promise<string[]> {
  const appDir = join(config.rootDir, config.appDir);
  const files: string[] = [];
  for (const ext of ['tsx', 'jsx', 'ts', 'js']) {
    const layout = join(appDir, `layout.${ext}`);
    if (!existsSync(layout)) continue;
    for (const m of (await readFile(layout, 'utf-8')).matchAll(/^\s*import\s+(['"])(\.{1,2}\/[^'"]+\.css)\1/gm)) files.push(resolve(appDir, m[2]));
    break;
  }
  if (files.length === 0) files.push(join(appDir, 'globals.css'));
  return files.filter((f) => existsSync(f));
}

/** Relative `url()`s as project URLs: `client.css` is served from another directory. */
function rebaseUrls(css: string, fileRel: string): string {
  return css.replace(/url\(\s*(['"]?)(\.{0,2}[^'")\s:]+)\1\s*\)/g, (all, q: string, url: string) => (/^[/#]/.test(url) ? all : `url(${q}/${posix.join(posix.dirname(fileRel), url)}${q})`));
}

/** `.pledge/__pledge__/client.css` for `pledge dev`. */
async function writeDevClientCss(config: StyleConfig, compiled: readonly string[]): Promise<void> {
  const parts: string[] = [];
  for (const file of await rootStyles(config)) {
    const rel = relative(config.rootDir, file).split(sep).join('/');
    const css = compiled.includes(rel) ? await readFile(join(config.rootDir, PRECOMPILED_CSS_DIR, rel), 'utf-8') : await compileCss(await readFile(file, 'utf-8'), file, config.rootDir);
    parts.push(`/* ${rel} */\n${rebaseUrls(css, rel)}`);
  }
  await writeIfChanged(join(config.rootDir, config.outDir, '__pledge__', 'client.css'), parts.join('\n'));
}

/**
 * Brings the dev stylesheets up to date. Called for every stylesheet request;
 * calls made while one is running share the next run. A compile error is
 * logged and the last good styles stay.
 */
export function createDevStyles(config: StyleConfig): () => Promise<void> {
  let running: Promise<void> | undefined;
  let next: Promise<void> | undefined;
  let lastError = '';
  const run = async () => {
    try {
      await writeDevClientCss(config, await precompileStyles(config));
      lastError = '';
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message !== lastError) console.error(`[pledgestack] ${message}`);
      lastError = message;
    }
  };
  const start = () => {
    running = run().finally(() => {
      running = undefined;
    });
    return running;
  };
  return () => {
    if (!running) return start();
    next ??= running.then(() => {
      next = undefined;
      return start();
    });
    return next;
  };
}
