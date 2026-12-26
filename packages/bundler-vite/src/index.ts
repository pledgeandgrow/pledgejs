import { join, dirname, basename, extname, relative, sep } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { BoundedLRUMap, MAX_TRANSFORM_CACHE_ENTRIES, FILE_CONVENTIONS, bundlerHostname, compileMDX, findMiddlewareFile, probePort, startOnBundlerPort } from 'pledgestack-shared';
import type {
  BundlerAdapter,
  BuildResult,
  DevServerHandle,
  DevServerOptions,
  TransformOptions,
  TransformResult,
} from 'pledgestack-shared';
import type { PledgeConfig } from 'pledgestack-shared';
import { ENTRY_FILE, isEntrySourceFile } from './route-entries';

const TRANSFORM_CACHE = new BoundedLRUMap<string, string>(MAX_TRANSFORM_CACHE_ENTRIES);

/**
 * Vite bundler adapter for PledgeStack.
 *
 * Uses Vite's dev server for development (with HMR) and Vite's build
 * (Rollup under the hood) for production.
 *
 * ## Usage in pledge.config.ts
 * ```typescript
 * import { defineConfig } from 'pledgestack-shared';
 *
 * export default defineConfig({
 *   bundler: 'vite',
 * });
 * ```
 *
 * Requires `vite` to be installed: `npm install vite`
 */
export const viteAdapter: BundlerAdapter = {
  name: 'vite',

  async build(config: PledgeConfig): Promise<BuildResult> {
    const start = Date.now();
    try {
      const { build: viteBuild } = await import('vite');
      const outDir = join(config.rootDir, config.outDir);
      const serverEntries = await collectServerEntries(config);

      // Build server bundle
      await viteBuild({
        root: config.rootDir,
        mode: 'production',
        plugins: [{
          name: 'pledge-mdx',
          enforce: 'pre',
          transform: (code, id) => (id.endsWith('.mdx') ? { code: compileMDX(code, basename(id, '.mdx'), config.render), map: null } : undefined),
        }],
        build: {
          outDir: join(outDir, 'server'),
          ssr: true,
          rollupOptions: {
            input: serverEntries,
            output: {
              format: 'esm',
              // Server entries keep their route path (no content hash):
              // resolveProductionPath() maps a source file to
              // <outDir>/server/<route>.js, which a hashed name would never match.
              entryFileNames: '[name].js',
              chunkFileNames: 'chunks/[name].[hash].js',
            },
          },
          target: 'es2022',
          minify: 'esbuild',
          // Enable source maps for production debugging — previously disabled,
          // making production stack traces un-actionable.
          sourcemap: true,
        },
        resolve: {
          alias: buildAliasMap(config),
        },
        logLevel: 'warn',
      });

      // Build client bundle (if not SSG-only)
      if (config.output !== 'export') {
        await viteBuild({
          root: config.rootDir,
          mode: 'production',
          build: {
            outDir: join(outDir, 'client'),
            ssr: false,
            rollupOptions: {
              // Without an input, Vite looks for an index.html that PledgeStack
              // projects do not have and the client build fails.
              input: clientEntries(serverEntries, findMiddlewareFile(config, (file) => existsSync(join(config.rootDir, file)))),
              output: {
                format: 'esm',
                entryFileNames: 'assets/[name].[hash].js',
                chunkFileNames: 'assets/[name].[hash].js',
                assetFileNames: 'assets/[name].[hash][extname]',
              },
            },
            target: 'es2022',
            minify: 'esbuild',
            sourcemap: true,
          },
          resolve: {
            alias: buildAliasMap(config),
          },
            logLevel: 'warn',
        });
      }

      return {
        outDir,
        success: true,
        durationMs: Date.now() - start,
      };
    } catch (err) {
      return {
        outDir: join(config.rootDir, config.outDir),
        success: false,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - start,
      };
    }
  },

  async startDevServer(
    config: PledgeConfig,
    options: DevServerOptions,
  ): Promise<DevServerHandle> {
    const { createServer } = await import('vite');
    const hostname = bundlerHostname(options.hostname);

    const { server, port } = await startOnBundlerPort({ hostname, configured: options.bundlerPort, appPort: options.port }, async (port) => {
      const server = await createServer({
        root: config.rootDir,
        mode: 'development',
        server: {
          port,
          // Otherwise Vite moves to the next port without saying which.
          strictPort: true,
          host: hostname,
          hmr: true,
        },
        resolve: {
          alias: buildAliasMap(config),
        },
        logLevel: 'info',
      });

      try {
        await server.listen();
      } catch (err) {
        await server.close();
        // Vite's error for a taken port has no code.
        await probePort(hostname, port);
        throw err;
      }
      return { server, port };
    });

    return {
      port,
      hostname,
      async stop() {
        await server.close();
      },
      reload(modulePath: string) {
        const mod = server.moduleGraph.getModuleById(modulePath);
        if (mod) {
          server.moduleGraph.invalidateModule(mod);
          server.ws.send({ type: 'full-reload' });
        }
      },
      reloadAll() {
        server.ws.send({ type: 'full-reload' });
      },
    };
  },

  async transformFile(
    sourcePath: string,
    options: TransformOptions,
  ): Promise<TransformResult> {
    const ext = extname(sourcePath);

    if (ext === '.mdx') {
      const { transformMDX } = await import('pledgestack-shared');
      return { fileUrl: await transformMDX(sourcePath, options.isDev, options.render) };
    }
    if (ext !== '.ts' && ext !== '.tsx' && ext !== '.jsx' && ext !== '.mjs') {
      return { fileUrl: pathToFileURL(sourcePath).href };
    }

    // In dev mode, Vite handles transforms via its dev server.
    // For production, use esbuild as a fast local fallback.
    const cacheKey = options.isDev ? `${sourcePath}:${Date.now()}` : sourcePath;
    const cached = TRANSFORM_CACHE.get(cacheKey);
    if (cached) return { fileUrl: cached, cached: true };

    const { transform } = await import('esbuild');
    const loader = ext === '.tsx' ? 'tsx' : ext === '.jsx' ? 'jsx' : 'ts';
    const sourceCode = await readFile(sourcePath, 'utf-8');
    const result = await transform(sourceCode, {
      loader,
      target: 'es2022',
      format: 'esm',
      sourcemap: 'inline',
      jsx: 'automatic',
      // render: 'html' pages compile for pledgestack/html; sprouts stay React (a file's own pragma wins).
      jsxImportSource: options.render === 'html' && !/\.sprout\.[jt]sx?$/.test(sourcePath) ? 'pledgestack/html' : 'react',
      define: {
        'process.env.NODE_ENV': options.isDev ? '"development"' : '"production"',
      },
    });

    const hash = createHash('sha256').update(sourcePath).digest('hex').slice(0, 12);
    const cacheDir = join(dirname(sourcePath), '.pledge-cache');
    const outFileName = basename(sourcePath, ext) + `.${hash}.js`;
    const outPath = join(cacheDir, outFileName);

    await mkdir(cacheDir, { recursive: true });
    await writeFile(outPath, result.code, 'utf-8');

    const fileUrl = pathToFileURL(outPath).href;
    TRANSFORM_CACHE.set(cacheKey, fileUrl);
    return { fileUrl };
  },

  resolveProductionPath(sourcePath: string, config: PledgeConfig): string {
    const ext = extname(sourcePath);
    const withoutExt = sourcePath.slice(0, -ext.length);
    const relativePath = withoutExt.replace(join(config.rootDir, config.appDir), '');
    const productionPath = join(config.rootDir, config.outDir, 'server', `${relativePath}.js`);

    if (existsSync(productionPath)) return productionPath;
    return sourcePath;
  },
};

// ── Helpers ──────────────────────────────────────────────────────────

function buildAliasMap(config: PledgeConfig): Record<string, string> {
  const alias: Record<string, string> = {};
  if (config.alias) {
    for (const [key, value] of Object.entries(config.alias)) {
      // Convert glob-style aliases (* wildcard) to Vite's path resolution
      const cleanKey = key.replace(/\/\*$/, '');
      const cleanValue = value.replace(/\/\*$/, '');
      alias[cleanKey] = join(config.rootDir, cleanValue);
    }
  }
  return alias;
}


/**
 * Basenames that are build entries: the route conventions plus the
 * non-convention modules the server loads by path (instrumentation.ts,
 * feed.ts). Only these are entries — everything else under app/ is a
 * helper pulled into the bundles through the import graph. Keeping every
 * source file as an entry (the previous behavior) wasted build passes and
 * emitted orphaned server/*.js files nothing routes to.
 */
const ENTRY_CONVENTIONS = new Set<string>([
  ...Object.keys(FILE_CONVENTIONS),
  'instrumentation',
  'feed',
  'robots',
  'sitemap',
]);

async function collectRouteEntries(appDir: string): Promise<Record<string, string>> {
  const entries: Record<string, string> = {};

  async function walk(dir: string): Promise<void> {
    const files = await readdir(dir, { withFileTypes: true });
    for (const entry of files) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        await walk(full);
      } else if (entry.isFile() && (isEntrySourceFile(entry.name) || entry.name === 'page.mdx')) {
        // Entry name = route path without extension, always with forward slashes.
        const name = relative(appDir, full).split(sep).join('/').replace(ENTRY_FILE, '').replace(/\.mdx$/, '');
        // `page.mdx` is the page only where no code file is.
        if (entry.name.endsWith('.mdx') && files.some((e) => /^(page|route)\.(tsx|ts|jsx|js)$/.test(e.name))) continue;
        if (!ENTRY_CONVENTIONS.has(basename(name))) continue;
        entries[name] = full;
      }
    }
  }

  if (existsSync(appDir)) await walk(appDir);
  return entries;
}

/** Client bundles exclude server-only entries (route handlers, middleware). */
function clientEntries(serverEntries: Record<string, string>, middleware: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, file] of Object.entries(serverEntries)) {
    const base = basename(name);
    // An .mdx page is static markup: nothing of it runs in the browser.
    if (file.endsWith('.mdx') || base === 'route' || base === 'middleware' || (middleware && file.split(sep).join('/').endsWith(`/${middleware}`))) continue;
    out[name] = file;
  }
  return out;
}

async function collectServerEntries(config: PledgeConfig): Promise<Record<string, string>> {
  const appDir = join(config.rootDir, config.appDir);
  const entries = await collectRouteEntries(appDir);

  // The app's middleware, also under another name. Outside the app folder it
  // is built as `middleware`, where the server looks for it.
  const middleware = findMiddlewareFile(config, (file) => existsSync(join(config.rootDir, file)));
  if (middleware) {
    const inApp = middleware.startsWith(`${config.appDir}/`);
    entries[inApp ? middleware.slice(config.appDir.length + 1).replace(ENTRY_FILE, '') : 'middleware'] = join(config.rootDir, middleware);
  }

  // Also check for a custom server entry
  const serverEntry = join(config.rootDir, 'server.ts');
  if (existsSync(serverEntry)) {
    entries['server'] = serverEntry;
  }

  return entries;
}

export default viteAdapter;
