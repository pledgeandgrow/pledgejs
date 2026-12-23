import { pathToFileURL } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { join, extname, basename } from 'node:path';
import type { PledgeConfig, BundlerAdapter } from 'pledgestack-shared';
import type { PageModule, LayoutModule, RouteHandlerModule, MiddlewareModule, LoadingModule, ErrorModule, NotFoundModule, HeadModule } from 'pledgestack-core';
import type { ResolvedRoute } from 'pledgestack-shared';
import { transformFile } from './transform';
import { bumpDevSsrGeneration, devSsrModuleUrl, installDevSsrLoader } from './dev-ssr-loader';

const DEV_HOOK_EXTS = new Set(['.ts', '.tsx', '.jsx', '.mts', '.js', '.mjs']);

export type LoadedModule = PageModule | LayoutModule | RouteHandlerModule | MiddlewareModule | LoadingModule | ErrorModule | NotFoundModule | HeadModule;

export interface ModuleLoader {
  /** Load a single route module by file path */
  load(filePath: string): Promise<LoadedModule>;
  /** Load all modules for a set of resolved routes */
  loadAll(routes: ResolvedRoute[]): Promise<Map<string, LoadedModule>>;
  /** Invalidate a specific module (for HMR) */
  invalidate(filePath: string): void;
  /** Invalidate all loaded modules */
  invalidateAll(): void;
  /** Load middleware from the app directory */
  loadMiddleware(): Promise<MiddlewareModule | null>;
  /** Why `loadAll` could not load this module, if it failed (dev overlay). */
  loadError?(filePath: string): unknown;
}

/**
 * Creates a module loader that dynamically imports route modules.
 *
 * In dev mode, TSX/TS files are transformed by the configured bundler
 * (PledgePack by default, or Vite/Rollup/Turbopack/Rsbuild/Webpack via BundlerAdapter).
 * In production, modules are pre-bundled and loaded from the output directory.
 *
 * @param config PledgeStack configuration
 * @param isDev Whether we're in dev mode
 * @param pledgepackPort Port of the bundler's dev server (legacy, used when no adapter is provided)
 * @param adapter Optional BundlerAdapter — if provided, used for transforms instead of the legacy transformFile
 */
export function createModuleLoader(
  config: PledgeConfig,
  isDev: boolean,
  pledgepackPort?: number,
  adapter?: BundlerAdapter,
): ModuleLoader {
  const cache = new Map<string, LoadedModule>();
  const middlewareCache = new Map<string, MiddlewareModule>();
  const loadErrors = new Map<string, unknown>();

  // ROADMAP-2 goals 113/116: in dev, a module hook transforms the whole
  // local import graph (not just the route module), one identity per
  // generation. Falls back to the per-module transform below.
  const devHooks = isDev && process.env.PLEDGE_DEV_SSR_LOADER !== '0' && installDevSsrLoader(config.rootDir, {
    alias: config.alias,
    jsxImportSource: config.render === 'html' ? 'pledgestack/html' : undefined,
    // pledgepack transforms SSR modules (goal 109); vite apps keep esbuild.
    transformServer: pledgepackPort && (!adapter || adapter.name === 'pledgepack') ? { port: pledgepackPort, hostname: config.pledgepack?.devServer?.host } : undefined,
  });

  async function resolveImportUrl(resolvedPath: string): Promise<string> {
    const ext = extname(resolvedPath);
    if (devHooks && DEV_HOOK_EXTS.has(ext)) return devSsrModuleUrl(resolvedPath);

    if (isDev && (ext === '.ts' || ext === '.tsx' || ext === '.jsx')) {
      if (adapter) {
        const result = await adapter.transformFile(resolvedPath, {
          isDev: true,
          devServerPort: pledgepackPort,
          rootDir: config.rootDir,
          hostname: config.pledgepack?.devServer?.host,
          render: config.render,
        });
        return result.fileUrl;
      }
      return transformFile(resolvedPath, true, pledgepackPort, config.rootDir, config.pledgepack?.devServer?.host);
    }

    return pathToFileURL(resolvedPath).href;
  }

  async function load(filePath: string): Promise<LoadedModule> {
    // Check cache first
    const cached = cache.get(filePath);
    if (cached) return cached;

    // Resolve the file path — in dev, import from source; in prod, from output
    const resolvedPath = isDev
      ? filePath
      : adapter
        ? adapter.resolveProductionPath(filePath, config)
        : resolveProductionPath(filePath, config);

    if (!existsSync(resolvedPath)) {
      throw new Error(`Module not found: ${resolvedPath}`);
    }

    let mod: unknown;
    try {
      const importUrl = await resolveImportUrl(resolvedPath);
      mod = await import(importUrl);
    } catch (err) {
      loadErrors.set(filePath, err);
      throw err;
    }

    const loaded = mod as LoadedModule;
    loadErrors.delete(filePath);
    cache.set(filePath, loaded);
    return loaded;
  }

  async function loadAll(routes: ResolvedRoute[]): Promise<Map<string, LoadedModule>> {
    const modules = new Map<string, LoadedModule>();

    const loadPromises = routes.map(async (route) => {
      try {
        const mod = await load(route.filePath);
        modules.set(route.filePath, mod);
        loadErrors.delete(route.filePath);
      } catch (err) {
        loadErrors.set(route.filePath, err);
        console.error(`[pledgestack] Failed to load module ${route.filePath}:`, err);
      }
    });

    await Promise.all(loadPromises);
    return modules;
  }

  function invalidate(filePath: string): void {
    // One file's change can affect any module importing it.
    if (devHooks) {
      invalidateAll();
      return;
    }
    cache.delete(filePath);
    // Also invalidate middleware if it matches
    middlewareCache.delete(filePath);
  }

  function invalidateAll(): void {
    if (devHooks) bumpDevSsrGeneration();
    cache.clear();
    loadErrors.clear();
    middlewareCache.clear();
  }

  async function loadMiddleware(): Promise<MiddlewareModule | null> {
    const middlewarePaths = [
      join(config.rootDir, config.appDir, 'middleware.ts'),
      join(config.rootDir, config.appDir, 'middleware.js'),
      join(config.rootDir, 'middleware.ts'),
      join(config.rootDir, 'middleware.js'),
    ];

    for (const middlewarePath of middlewarePaths) {
      if (!existsSync(middlewarePath)) continue;

      const cached = middlewareCache.get(middlewarePath);
      if (cached) return cached;

      // Production never imports TypeScript source: it loads the built
      // artifact, or fails loudly. Silently serving without auth middleware
      // is the dangerous direction.
      let importUrl: string;
      if (isDev) {
        importUrl = await resolveImportUrl(middlewarePath);
      } else {
        importUrl = pathToFileURL(resolveProductionMiddlewarePath(middlewarePath)).href;
      }

      try {
        const mod = await import(importUrl);
        const middleware = mod as MiddlewareModule;
        middlewareCache.set(middlewarePath, middleware);
        return middleware;
      } catch (err) {
        console.error(`[pledgestack] Failed to load middleware ${middlewarePath}:`, err);
        if (!isDev) {
          throw new Error(
            `[pledgestack] SECURITY: middleware exists (${middlewarePath}) but could not be loaded in production — ` +
            'refusing to start without it. Fix the error above or remove the middleware file. ' +
            `Cause: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        return null;
      }
    }

    return null;
  }

  /**
   * Production resolution for a middleware source file. Prefers the bundler's
   * built output (.pledge/server/middleware.js — the bundlers compile every
   * module under the app dir). Plain JS sources may be imported as-is. Anything
   * else (TS with no build output) throws: Node cannot import it, and the
   * app must not silently run without its middleware.
   */
  function resolveProductionMiddlewarePath(sourcePath: string): string {
    const ext = extname(sourcePath);
    const appRoot = join(config.rootDir, config.appDir);
    const underApp = sourcePath.startsWith(appRoot);
    if (underApp) {
      try {
        const built = adapter
          ? adapter.resolveProductionPath(sourcePath, config)
          : resolveProductionPath(sourcePath, config);
        if (existsSync(built)) return built;
      } catch {
        // fall through to the checks below
      }
    }
    // Root-level middleware is outside the bundled app dir; a build may still
    // have emitted it next to the server modules.
    const emitted = join(config.rootDir, config.outDir, 'server', 'middleware.js');
    if (!underApp && existsSync(emitted)) return emitted;

    if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return sourcePath;

    throw new Error(
      `[pledgestack] SECURITY: middleware ${sourcePath} has no built output in ${join(config.rootDir, config.outDir, 'server')} — ` +
      'refusing to start without it (it would silently not be enforced). ' +
      `Run "pledge build" first, and keep middleware${ext} inside "${config.appDir}/" (bundled) or ship it as plain middleware.js.`,
    );
  }

  return { load, loadAll, invalidate, invalidateAll, loadMiddleware, loadError: (filePath: string) => loadErrors.get(filePath) };
}

/**
 * Resolves a source file path to its production bundle path.
 * In production, modules are bundled by the configured bundler into the output directory.
 *
 * Resolution strategy:
 *   1. Direct mapping: app/page.tsx → .pledge/server/app/page.js
 *   2. Alternative extensions: .mjs, .cjs
 *   3. Index file: app/blog/page.tsx → .pledge/server/app/blog/page/index.js
 *   4. Route manifest lookup (if __pledge_ps_manifest.json exists)
 *
 * Throws a clear error if the module cannot be resolved.
 */
function resolveProductionPath(sourcePath: string, config: PledgeConfig): string {
  const ext = extname(sourcePath);
  const withoutExt = sourcePath.slice(0, -ext.length);
  const relativePath = withoutExt.replace(join(config.rootDir, config.appDir), '');
  const serverOutDir = join(config.rootDir, config.outDir, 'server');

  // Strategy 1: Direct mapping with .js extension
  const directPath = join(serverOutDir, `${relativePath}.js`);
  if (existsSync(directPath)) return directPath;

  // Strategy 2: Try .mjs and .cjs extensions
  for (const altExt of ['.mjs', '.cjs']) {
    const altPath = join(serverOutDir, `${relativePath}${altExt}`);
    if (existsSync(altPath)) return altPath;
  }

  // Strategy 3: Try index file (e.g., page.tsx → page/index.js)
  const indexDir = basename(withoutExt);
  const indexPath = join(serverOutDir, relativePath, indexDir, 'index.js');
  if (existsSync(indexPath)) return indexPath;

  // Strategy 4: Route manifest lookup
  const manifestPath = join(config.rootDir, config.outDir, '__pledge_ps_manifest.json');
  if (existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
      const allRoutes = [
        ...(manifest.frontend ?? []),
        ...(manifest.api ?? []),
        ...(manifest.backend ?? []),
      ];
      const relSource = sourcePath.replace(join(config.rootDir, config.appDir), '').replace(/^[\\/]+/, '');
      const match = allRoutes.find((r: { file?: string }) => r.file?.replace(/\\/g, '/') === relSource);
      if (match) {
        const manifestOutPath = join(serverOutDir, match.file.replace(/\.[^.]+$/, '.js'));
        if (existsSync(manifestOutPath)) return manifestOutPath;
      }
    } catch {
      // Manifest parse error — continue to error
    }
  }

  throw new Error(
    `Production module not found: ${sourcePath}\n` +
    `Expected bundled output at: ${directPath}\n` +
    `Tried alternatives: ${relativePath}.mjs, ${relativePath}.cjs, ${relativePath}/${indexDir}/index.js\n` +
    `Did you run "pledge build" first?`
  );
}
