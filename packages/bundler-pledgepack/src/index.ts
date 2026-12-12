import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { join, extname, relative } from 'node:path';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { FILE_CONVENTIONS } from 'pledgestack-shared';
import type {
  BundlerAdapter,
  BuildResult,
  DevServerHandle,
  DevServerOptions,
  TransformOptions,
  TransformResult,
} from 'pledgestack-shared';
import type { PledgeConfig } from 'pledgestack-shared';
import { resolveBinary, runPledgepack, usesContractV3 } from './binary-resolver';
import { planClientEntries, writeClientEntries } from './entries';
import { routeAssetsFromManifest, writeRouteAssets } from './route-assets';
import { validateManifestFile, type ManifestV3 } from './manifest';
export { resolveBinary, runPledgepack };
import { EXPECTED_MANIFEST_SCHEMA_VERSION, isSafeManifestFile, resolveContained } from './manifest';
export { LATEST_MANIFEST_SCHEMA_VERSION, type ManifestV3, type ManifestEntryV3, type ManifestRouteV3 } from './manifest';
export { EXPECTED_MANIFEST_SCHEMA_VERSION, isSafeManifestFile, resolveContained, validateManifestFile, validateRouteManifest } from './manifest';
import { PLEDGEPACK_DEFAULT_PORT } from './transforms';
import { contractArgs, createBuildPolicy, createBuildPolicyV2, writeBuildPolicy, writeBuildPolicyV2 } from './policy';
import { PledgepackDiagnosticsError, formatDiagnostics, readDiagnostics } from './diagnostics';
export * from './policy';
export * from './diagnostics';
export { manifestCapabilities, manifestCspSources, MANIFEST_TRUSTED_KEYS_ENV, canonicalJson } from './manifest';
export type { ManifestV2, ManifestRouteV2, ManifestClientAsset, ManifestValidation } from './manifest';
export { MIN_PLEDGEPACK_VERSION } from './binary-resolver';
export { pledgepackBinaryVersion, usesContractV3, CONTRACT_V3_PLEDGEPACK_VERSION } from './binary-resolver';
export { planClientEntries, writeClientEntries, toPledgepackPath, readHydrationMode, islandImports, GEN_CLIENT_DIR, DEFAULT_CLIENT_MODULE, type ClientEntryPlan, type PageEntryPlan, type PolicyEntry, type HydrationMode, type EntryKind } from './entries';
export { routeAssetsFromManifest, writeRouteAssets, clientFileUrl, ROUTE_ASSETS_FILE, type RouteAssets, type PageAssets, type AssetRef } from './route-assets';
export { securityPanelData, scanRouteSource, collectRouteSecurityFacts, grantedCapabilities, type RouteSecurityFacts, type RouteSecurityPanel } from './security-panel';
export { jsBudgetReport, jsBudgetReportFromManifest, formatJsBudgetReport, budgetFor, type JsBudgetConfig, type JsBudgetReport, type RouteJsBudget } from './js-budget';

/**
 * CONTRACT §2–§3: write `.pledge/build-policy.json` for this config and
 * return the global flags (`--framework pledgestack --policy <path>`) every
 * pledgepack invocation must carry.
 */
export function preparePolicyArgs(config: PledgeConfig, opts: { dev?: boolean } = {}): string[] {
  const policyPath = writeBuildPolicy(config.rootDir, createBuildPolicy(config, opts));
  return contractArgs(policyPath);
}

/**
 * `pledge dev` writes transformed modules to `.pledge-cache/` directories
 * next to their sources. They are not app code: left in `app/`, a later
 * production build would scan them (CONTRACT §3 graph) and report their
 * transpiled helpers as capability violations. Removed before every build.
 */
export async function removeDevTransformCaches(rootDir: string, dirs: readonly string[] = ['app', 'src', 'lib', 'components']): Promise<string[]> {
  const removed: string[] = [];
  const visit = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === 'node_modules') continue;
      const p = join(dir, e.name);
      if (e.name === '.pledge-cache') {
        await rm(p, { recursive: true, force: true });
        removed.push(p);
      } else {
        await visit(p);
      }
    }
  };
  for (const d of dirs) await visit(join(rootDir, d));
  return removed;
}

/**
 * Cached route manifest (loaded once per build, not per request).
 * Invalidated when `resolveProductionPath` is called after a fresh build
 * (the manifest's mtime changes).
 */
let cachedManifest: { routes: Array<{ file?: string }>; manifestPath: string; mtime: number } | null = null;

/**
 * PledgePack's own startup banner (printed with println!, so RUST_LOG can't
 * silence it). PledgeStack prints the one URL users should open instead.
 */
// eslint-disable-next-line no-control-regex -- matching ANSI color codes in the binary's banner
const PLEDGEPACK_BANNER_LINE = /^\s*$|dev server starting\.\.\.|^\s*(?:\x1b\[\d+m)*→(?:\x1b\[\d+m)*\s+https?:\/\/|Ready in \d+ms/;

/** Line-buffers a child stream into `out`, dropping PledgePack banner lines. */
export function forwardFiltered(stream: NodeJS.ReadableStream | null, out: NodeJS.WritableStream): void {
  if (!stream) return;
  let pending = '';
  stream.setEncoding('utf-8');
  stream.on('data', (chunk: string) => {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    const kept = lines.filter((line) => !PLEDGEPACK_BANNER_LINE.test(line));
    if (kept.length) out.write(kept.join('\n') + '\n');
  });
  stream.on('end', () => {
    if (pending && !PLEDGEPACK_BANNER_LINE.test(pending)) out.write(pending + '\n');
  });
}

/**
 * PledgePack bundler adapter.
 *
 * Wraps the existing PledgePack Rust binary for build, dev server,
 * and file transformation. This is the default bundler for PledgeStack.
 *
 * Manifest contract:
 *   - PledgePack owns route discovery and manifest generation
 *     (__pledge_ps_manifest.json); this adapter consumes the manifest as a
 *     fallback in resolveProductionPath.
 *   - This adapter owns the TS/TSX transformation (delegating to the
 *     pledgepack binary).
 *   - See pledgepack/docs/CONNECTION.md for the full responsibility split.
 *
 * transformFile delegates to pledgestack-server's transformFile so that
 * .mdx/.ts/.tsx go through the SAME code path as the no-adapter fallback.
 */
/**
 * PJ-76 ⇄ PP-98: `security: "strict"` in pledge.config propagates to every
 * spawned PledgePack process via `PLEDGE_SECURITY_PRESET=strict`. PledgePack
 * treats the env var as raise-only — it can tighten a deployment to strict
 * but can never weaken a strict file config. One switch, both sides
 * enforced (strict refuses unsigned plugins, insecure remote cache,
 * sourcesContent maps, inline event handlers, entropy-tier secret hits).
 */
export function securityPresetEnv(config: PledgeConfig): Record<string, string> {
  return config.security === 'strict' ? { PLEDGE_SECURITY_PRESET: 'strict' } : {};
}

export const pledgepackAdapter: BundlerAdapter = {
  name: 'pledgepack',

  async build(config: PledgeConfig): Promise<BuildResult> {
    const start = Date.now();
    try {
      await removeDevTransformCaches(config.rootDir);
      if (usesContractV3()) return await buildContractV3(config, start);
      const policyArgs = preparePolicyArgs(config);
      const aliasArgs = await pledgepackAliasArgs(config);
      await runPledgepack([...policyArgs, ...aliasArgs, 'build', '--out-dir', config.outDir], {
        env: securityPresetEnv(config),
        cwd: config.rootDir,
      });
      // Warnings (budgets, CSP in standard mode) arrive in the same file.
      const warnings = readDiagnostics(config.rootDir);
      // PledgePack only emits client chunks — bundle each route module into
      // .pledge/server/ for SSG/SSR, matching the layout every other adapter
      // produces and resolveProductionPath expects.
      await buildServerModules(config);
      // The rendered HTML references /__pledge__/client.js for hydration —
      // in production there is no dev server to synthesise that module, so
      // bundle a self-contained equivalent (route map + client runtime +
      // react) into the out dir where the static server can reach it.
      await buildClientBundle(config);
      return {
        outDir: join(config.rootDir, config.outDir),
        success: true,
        durationMs: Date.now() - start,
        ...(warnings && warnings.diagnostics.length
          ? { diagnostics: { rendered: formatDiagnostics(warnings, { color: process.stdout.isTTY }), items: warnings.diagnostics } }
          : {}),
      };
    } catch (err) {
      if (err instanceof PledgepackDiagnosticsError) {
        return {
          outDir: join(config.rootDir, config.outDir),
          success: false,
          error: err.message,
          durationMs: Date.now() - start,
          diagnostics: {
            exitCode: err.exitCode,
            rendered: formatDiagnostics(err.diagnostics, { color: process.stdout.isTTY }),
            items: err.diagnostics.diagnostics,
          },
        };
      }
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
    const port = options.bundlerPort ?? PLEDGEPACK_DEFAULT_PORT;
    const hostname = options.hostname ?? 'localhost';

    const resolvedBinary = resolveBinary();
    if (!resolvedBinary) {
      throw new Error(
        'PledgePack binary not found. Run "cargo build --release" in the pledgepack package.',
      );
    }
    // Re-bound to a plain `string`-typed const: `resolvedBinary`'s
    // null-check above narrows it within this function, but TypeScript
    // doesn't carry that narrowing into the nested closures below
    // (`attachCrashHandler`'s `setTimeout` callback, specifically) since
    // it can't prove none of them run before the narrowing "could" be
    // invalidated — rebinding sidesteps the question instead of fighting it.
    const binary: string = resolvedBinary;

    // Goal 80: probe the port before spawning, so a conflict surfaces as an
    // immediate, specific error instead of a generic 5s "did not start"
    // timeout from waitForServer with no indication of why.
    await checkPortAvailable(hostname, port);

    const aliasArgs = await pledgepackAliasArgs(config);
    const spawnArgs = [...preparePolicyArgs(config, { dev: true }), ...aliasArgs, 'dev', '--port', String(port), '--host', hostname];
    // Access token for the internal PledgePack dev server. PledgePack reads
    // PLEDGEPACK_DEV_TOKEN (consumed-and-removed on its side, so it can't be
    // inlined into client modules) and requires it on every request; this
    // process reads the same env var to attach X-Pledge-Token on the dev
    // proxy, WS upgrade, and server-side transform fetches. Browsers never
    // see it — all bundler traffic goes through the Node proxy.
    const devToken = randomBytes(16).toString('hex');
    process.env.PLEDGEPACK_DEV_TOKEN = devToken;
    // PledgePack is an internal backend of `pledge dev`: its INFO tracing and
    // its own "server running at :3001" banner duplicated PledgeStack's output
    // and advertised the wrong URL. Keep warnings/errors, drop the rest —
    // unless the user opted into RUST_LOG themselves.
    const spawnOpts = {
      stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
      cwd: config.rootDir,
      env: {
        ...process.env,
        ...securityPresetEnv(config),
        PLEDGEPACK_DEV_TOKEN: devToken,
        RUST_LOG: process.env.RUST_LOG ?? 'warn',
      },
    };
    const spawnQuiet = () => {
      const child = spawn(binary, spawnArgs, spawnOpts);
      forwardFiltered(child.stdout, process.stdout);
      forwardFiltered(child.stderr, process.stderr);
      return child;
    };

    let proc = spawnQuiet();
    let stopped = false;
    let restartCount = 0;
    const MAX_RESTARTS = 5;

    // Goal 78-79: track a startup-time failure (spawn error or the process
    // exiting before it ever became reachable) so `waitForServer`'s retry
    // loop can fail fast and with a real cause, instead of retrying blindly
    // for the full 5s timeout and reporting only "did not start" — spawn
    // failures, immediate crashes, ECONNREFUSED-while-still-booting, and
    // ECONNRESET-after-crashing previously all looked identical to the
    // caller.
    let startupFailure: Error | null = null;
    let resolveStartupFailure: (() => void) | null = null;
    const startupFailurePromise = new Promise<void>((resolve) => {
      resolveStartupFailure = resolve;
    });

    function bindStartupFailureHandlers(p: ChildProcess) {
      const onSpawnError = (err: Error) => {
        startupFailure = new Error(
          `Failed to launch the PledgePack dev server binary (${binary}): ${err.message}`,
        );
        resolveStartupFailure?.();
      };
      const onEarlyExit = (code: number | null, signal: NodeJS.Signals | null) => {
        startupFailure = new Error(
          `PledgePack dev server process exited before it started responding ` +
            `(code=${code ?? 'null'}, signal=${signal ?? 'none'}). Check its output above for the real cause.`,
        );
        resolveStartupFailure?.();
      };
      p.once('error', onSpawnError);
      p.once('exit', onEarlyExit);
      return { onSpawnError, onEarlyExit };
    }

    const startupHandlers = bindStartupFailureHandlers(proc);

    try {
      await Promise.race([
        waitForServer(hostname, port, 5000, () => startupFailure),
        startupFailurePromise.then(() => {
          throw startupFailure ?? new Error('PledgePack dev server failed to start');
        }),
      ]);
    } finally {
      // These handlers were only for detecting a *startup* failure; once
      // we're past startup (success or failure) the crash-handling below
      // takes over instead.
      proc.off('error', startupHandlers.onSpawnError);
      proc.off('exit', startupHandlers.onEarlyExit);
    }

    // Goal 83: bounded auto-restart if the dev server crashes *after*
    // successfully starting (not during startup, which is handled above).
    // Exponential backoff (1s, 2s, 4s, ... capped at 30s), gives up after
    // MAX_RESTARTS so a persistently-crashing binary doesn't restart
    // forever and mask the underlying problem.
    function attachCrashHandler(p: ChildProcess) {
      p.on('exit', (code, signal) => {
        if (stopped) return; // Expected exit via stop() below.
        if (restartCount >= MAX_RESTARTS) {
          console.error(
            `[pledgepack] dev server crashed (code=${code ?? 'null'}, signal=${signal ?? 'none'}) ` +
              `and has exceeded ${MAX_RESTARTS} restart attempts — giving up. Run "pledge dev" ` +
              `directly to see the underlying error.`,
          );
          return;
        }
        const delayMs = Math.min(1000 * 2 ** restartCount, 30000);
        restartCount++;
        console.error(
          `[pledgepack] dev server crashed (code=${code ?? 'null'}, signal=${signal ?? 'none'}) — ` +
            `restarting in ${delayMs}ms (attempt ${restartCount}/${MAX_RESTARTS})`,
        );
        setTimeout(() => {
          if (stopped) return;
          proc = spawnQuiet();
          attachCrashHandler(proc);
        }, delayMs);
      });
    }
    attachCrashHandler(proc);

    return {
      port,
      hostname,
      async stop() {
        stopped = true;
        await stopProcessGracefully(proc);
      },
    };
  },

  async transformFile(
    sourcePath: string,
    options: TransformOptions,
  ): Promise<TransformResult> {
    // Delegate to the server's transformFile — one code path with the
    // no-adapter fallback.
    const { transformFile: serverTransformFile } = await import('pledgestack-server');
    const fileUrl = await serverTransformFile(
      sourcePath,
      options.isDev,
      options.devServerPort,
      options.rootDir,
      options.hostname,
    );
    return { fileUrl };
  },

  resolveProductionPath(sourcePath: string, config: PledgeConfig): string {
    const ext = extname(sourcePath);
    const withoutExt = sourcePath.slice(0, -ext.length);
    const relativePath = withoutExt.replace(join(config.rootDir, config.appDir), '');
    const serverOutDir = join(config.rootDir, config.outDir, 'server');

    // Strategy 1: Route manifest lookup (pledgepack generates __pledge_ps_manifest.json)
    // The manifest is loaded once and cached — avoids sync I/O on every request.
    const manifestPath = join(config.rootDir, config.outDir, '__pledge_ps_manifest.json');
    const manifest = loadManifest(manifestPath);
    if (manifest) {
      const allRoutes = manifest;
      const relSource = sourcePath.replace(join(config.rootDir, config.appDir), '').replace(/^[\\/]+/, '');
      const match = allRoutes.find((r: { file?: string }) => r.file?.replace(/\\/g, '/') === relSource);
      if (match && typeof match.file === 'string') {
        // resolveContained keeps a tampered manifest's `file` from escaping
        // serverOutDir (manifest files are attacker-writable build output).
        const manifestOutPath = resolveContained(serverOutDir, match.file.replace(/\.[^.]+$/, '.js'));
        if (manifestOutPath && existsSync(manifestOutPath)) return manifestOutPath;
      }
    }

    // Strategy 2: Direct mapping with .js extension
    const directPath = join(serverOutDir, `${relativePath}.js`);
    if (existsSync(directPath)) return directPath;

    // Strategy 3: Try .mjs and .cjs extensions
    for (const altExt of ['.mjs', '.cjs']) {
      const altPath = join(serverOutDir, `${relativePath}${altExt}`);
      if (existsSync(altPath)) return altPath;
    }

    // Strategy 4: Try index file (e.g., page.tsx → page/index.js)
    const indexDir = relativePath.split(/[\\/]/).pop() ?? relativePath;
    const indexPath = join(serverOutDir, relativePath, indexDir, 'index.js');
    if (existsSync(indexPath)) return indexPath;

    throw new Error(
      `Production module not found: ${sourcePath}\n` +
      `Expected bundled output at: ${directPath}\n` +
      `Tried alternatives: ${relativePath}.mjs, ${relativePath}.cjs, ${relativePath}/${indexDir}/index.js\n` +
      `Did you run "pledge build" first?`
    );
  },
};

// ── Helpers ──────────────────────────────────────────────────────────

/**
 * Basenames that are server build entries: the route conventions
 * (`FILE_CONVENTIONS` — page/layout/route/middleware/…) plus the
 * non-convention modules the server loads directly by path
 * (`instrumentation.ts`, `feed.ts`).
 */
const SERVER_ENTRY_NAMES = new Set<string>([
  ...Object.keys(FILE_CONVENTIONS),
  'instrumentation',
  'feed',
]);

/** Extensions that can carry a server entry module. */
const SERVER_ENTRY_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.mdx',
]);

/**
 * Recursively collects server build entries under the app directory — route
 * convention files ONLY, a real entry graph. Non-convention files
 * (co-located components, utils, `*.test.*`, `*.d.ts`) are deliberately not
 * entries: esbuild pulls them into each entry's bundle through the import
 * graph, and the module loader never resolves a helper file to a standalone
 * output. Previously every source file under app/ was compiled as its own
 * entry — a wasted esbuild pass per helper that also emitted orphaned
 * `server/*.js` artifacts nothing routes to. (`page.d.ts` → base `page.d`,
 * `error.test.ts` → `error.test`, so declarations and tests are excluded
 * for free by the convention check.)
 */
export async function collectServerEntryFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  if (!existsSync(dir)) return files;

  async function walk(d: string) {
    const entries = await readdir(d, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(d, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        await walk(fullPath);
      } else {
        const ext = extname(entry.name);
        if (!SERVER_ENTRY_EXTS.has(ext)) continue;
        if (SERVER_ENTRY_NAMES.has(entry.name.slice(0, -ext.length))) {
          files.push(fullPath);
        }
      }
    }
  }

  await walk(dir);
  return files;
}

/**
 * Bundles each app route module into `.pledge/server/<rel>.js` (ESM) so
 * `resolveProductionPath` can find production modules for SSG and the Node
 * production server. PledgePack's own build output is client-only — this
 * mirrors the server build every other adapter does on top of its client
 * bundle.
 */
async function buildServerModules(config: PledgeConfig): Promise<void> {
  const appDir = join(config.rootDir, config.appDir);
  const routeFiles = await collectServerEntryFiles(appDir);
  if (routeFiles.length === 0) return;

  const serverOutDir = join(config.rootDir, config.outDir, 'server');
  await mkdir(serverOutDir, { recursive: true });

  const { build: esbuild } = await import('esbuild');
  const external = [
    'react',
    'react-dom',
    'react/jsx-runtime',
    'react-dom/server',
    'pledgestack-core',
    'pledgestack-shared',
    'pledgestack-server',
  ];

  for (const routeFile of routeFiles) {
    const ext = extname(routeFile);
    const relPath = relative(appDir, routeFile);
    const outName = relPath.slice(0, -ext.length) + '.js';

    let input = routeFile;
    // esbuild can't parse .mdx — run it through the
    // shared transform pipeline first and bundle the transformed JS instead.
    if (TRANSFORM_FIRST_EXTS.has(ext)) {
      const { fileUrl } = await pledgepackAdapter.transformFile(routeFile, {
        isDev: false,
        rootDir: config.rootDir,
      });
      input = fileURLToPath(fileUrl);
    }

    await esbuild({
      entryPoints: [input],
      bundle: true,
      format: 'esm',
      platform: 'node',
      jsx: 'automatic',
      target: 'es2022',
      external,
      alias: buildPledgepackAliasMap(config),
      // Server modules render markup, not styles — stub stylesheet imports so
      // esbuild never parses them (a `@import "tailwindcss"` would otherwise
      // fail to resolve: the package's `.` export only maps under the `style`
      // condition, and PledgePack already expands it for the client bundle).
      loader: {
        '.css': 'empty',
        '.scss': 'empty',
        '.sass': 'empty',
        '.less': 'empty',
      },
      outfile: join(serverOutDir, outName),
      logLevel: 'warning',
    });
  }
}

/** Conventions whose default export hydrates client-side (route handlers,
 * middleware, head, and image generators are server-only — bundling them
 * would drag node builtins into the browser bundle). */
const CLIENT_ROUTE_CONVENTIONS = new Set([
  'page',
  'layout',
  'loading',
  'error',
  'global-error',
  'template',
  'not-found',
]);

/** Extensions the local transform pipeline can compile to plain JS/JSX for
 * esbuild (everything else esbuild loads directly). */
const TRANSFORM_FIRST_EXTS = new Set(['.mdx']);

/** Mirrors pledgestack-client's routeMapKey / server's virtual-modules. */
function clientRouteMapKey(convention: string, pattern: string): string {
  return convention === 'page' || convention === 'route' ? pattern : `${convention}:${pattern}`;
}

interface ClientRouteFile {
  relativePath: string;
  convention: string;
  routePattern: string;
}

/**
 * Scans the app dir for component conventions — mirrors scanRouteFiles in
 * pledgestack-server's virtual-modules.ts (route groups / parallel slots
 * contribute no URL segment).
 */
function scanClientRouteFiles(appDir: string): ClientRouteFile[] {
  const results: ClientRouteFile[] = [];
  const fileRe = /\.(tsx|ts|jsx|js)$/;

  function walk(dir: string, prefix: string) {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry);
      let stat;
      try {
        stat = statSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (entry.startsWith('.') || entry === 'node_modules') continue;
        let segment = entry;
        if (/^\([^)]+\)$/.test(segment)) segment = '';
        if (segment.startsWith('@')) segment = '';
        walk(fullPath, prefix + '/' + segment);
      } else if (stat.isFile() && fileRe.test(entry)) {
        const base = entry.replace(fileRe, '');
        if (!CLIENT_ROUTE_CONVENTIONS.has(base)) continue;
        const relPath = relative(appDir, fullPath).split(/[\\/]/).join('/');
        let pattern = prefix || '/';
        pattern = pattern.replace(/\/+/g, '/') || '/';
        if (pattern.endsWith('/') && pattern !== '/') pattern = pattern.slice(0, -1);
        results.push({ relativePath: relPath, convention: base, routePattern: pattern });
      }
    }
  }

  walk(appDir, '');
  return results;
}

/**
 * CONTRACT-V3 build (ROADMAP-2 goals 101–108): pledgejs generates one entry
 * per route / island plus the runtime, writes policy v2, pledgepack builds
 * the single client build, and the manifest v3 becomes the per-page asset
 * table the server injects into HTML. The esbuild `client.js` is not built.
 */
export async function buildContractV3(config: PledgeConfig, start = Date.now()): Promise<BuildResult> {
  const root = config.rootDir;
  const outAbs = join(root, config.outDir);
  const plan = planClientEntries(root, config.appDir, {
    defaultHydration: config.hydration,
  });
  writeClientEntries(root, plan);
  const policy = createBuildPolicyV2(config, { entries: plan.entries });
  const policyPath = writeBuildPolicyV2(root, policy);
  const aliasArgs = await pledgepackAliasArgs(config);
  await runPledgepack([...contractArgs(policyPath), ...aliasArgs, 'build', '--out-dir', config.outDir], {
    env: securityPresetEnv(config),
    cwd: root,
  });
  const warnings = readDiagnostics(root);
  const checked = validateManifestFile(join(outAbs, '__pledge_ps_manifest.json'), { strict: true });
  if (!checked.ok || !checked.manifest) throw new Error(`pledgepack manifest rejected: ${checked.errors.join('; ')}`);
  if (checked.manifest.schema_version !== 3) {
    throw new Error(`pledgepack wrote manifest v${String(checked.manifest.schema_version)}; CONTRACT-V3 requires v3 (pledgepack >= 0.6.0)`);
  }
  writeRouteAssets(outAbs, routeAssetsFromManifest(checked.manifest as unknown as ManifestV3, plan));
  await buildServerModules(config);
  // A stale esbuild bundle from an earlier v2 build must not be served.
  await rm(join(outAbs, '__pledge__', 'client.js'), { force: true });
  return {
    outDir: outAbs,
    success: true,
    durationMs: Date.now() - start,
    ...(warnings && warnings.diagnostics.length
      ? { diagnostics: { rendered: formatDiagnostics(warnings, { color: process.stdout.isTTY }), items: warnings.diagnostics } }
      : {}),
  };
}

/**
 * Bundles the hydration entry — route map + client runtime + react — into
 * `outDir/__pledge__/client.js`. The SSR shells reference that URL for
 * hydration; in dev the virtual module intercepts it first, in production
 * the static server serves this bundle instead.
 */
async function buildClientBundle(config: PledgeConfig): Promise<void> {
  const appDir = join(config.rootDir, config.appDir);
  const files = scanClientRouteFiles(appDir);
  if (files.length === 0) return;

  // Component files esbuild can't load natively (.mdx)
  // go through the shared transform pipeline first; their imports then point
  // at the generated .pledge-cache JS so the client bundle is framework-real.
  const routeImports: string[] = [];
  const routeEntries: string[] = [];
  for (const file of files) {
    const abs = join(appDir, file.relativePath);
    let spec = `./${file.relativePath}`;
    if (TRANSFORM_FIRST_EXTS.has(extname(abs))) {
      const { fileUrl } = await pledgepackAdapter.transformFile(abs, {
        isDev: false,
        rootDir: config.rootDir,
      });
      spec = `./${relative(appDir, fileURLToPath(fileUrl)).split(/[\\/]/).join('/')}`;
    }
    const varName = `mod_${routeEntries.length}`;
    routeImports.push(`import ${varName} from ${JSON.stringify(spec)};`);
    const key = clientRouteMapKey(file.convention, file.routePattern);
    routeEntries.push(`  ${JSON.stringify(key)}: { type: ${JSON.stringify(file.convention)}, component: ${varName} }`);
  }

  // Same bootstrap as the dev virtual client script: rebuild the server's
  // element tree from window.__PLEDGE_ROUTE__ and hydrate #__pledge_root__.
  const entrySource = `import { hydrateRoot } from 'react-dom/client';
import { createElement } from 'react';
import { RouterProvider, resolveRouteElement, initPledgeHydration } from 'pledgestack-client';
${routeImports.join('\n')}

const routes = {
${routeEntries.join(',\n')}
};

const root = document.getElementById('__pledge_root__');
if (root) {
  const routeData = window.__PLEDGE_ROUTE__ || { pattern: window.location.pathname, params: {}, searchParams: {} };
  const tree = resolveRouteElement(routes, routeData);
  const app = createElement(RouterProvider, { children: tree });
  try {
    hydrateRoot(root, app, {
      onRecoverableError(error) {
        console.error('[pledgestack] React hydration recoverable error:', error);
      },
    });
  } catch (e) {
    console.error('[pledgestack] Hydration failed, falling back to client render:', e);
    const { createRoot } = await import('react-dom/client');
    createRoot(root).render(app);
  }
  try { initPledgeHydration(); } catch (e) { console.error('[pledgestack] pledge hydration failed:', e); }
}
`;

  const { build: esbuild } = await import('esbuild');
  const outDir = join(config.rootDir, config.outDir, '__pledge__');
  await mkdir(outDir, { recursive: true });
  // dist/client.js retains a few Node-context references (env checks,
  // process.cwd/process.emit guards) — inject a browser shim for `process`
  // rather than weakening with defines (esbuild define can't map callables).
  const shimPath = join(outDir, '.process-shim.mjs');
  await writeFile(
    shimPath,
    'export const process = { env: { NODE_ENV: "production" }, cwd: () => "/", emit: () => undefined, browser: true };\n',
    'utf-8',
  );
  try {
    await esbuild({
      stdin: { contents: entrySource, resolveDir: appDir, loader: 'js' },
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      target: 'es2022',
      // Production bundle: fold NODE_ENV at build time so React's
      // `index.js` drops its development build (a runtime shim alone kept
      // both — 1.25 MB, and the dev build ran), and minify. Without these
      // the hydration bundle was ~5x larger than the JS budget report said.
      define: { 'process.env.NODE_ENV': '"production"' },
      minify: true,
      legalComments: 'eof',
      // The client runtime is the framework's bundled dist — the same module
      // the dev import map points at (/node_modules/pledgestack/dist/client.js).
      alias: { 'pledgestack-client': 'pledgestack/client' },
      inject: [shimPath],
      // Styles ship via /__pledge__/client.css — stub imports so esbuild
      // never tries to resolve the tailwind package's style-only export.
      loader: {
        '.css': 'empty',
        '.scss': 'empty',
        '.sass': 'empty',
        '.less': 'empty',
      },
      outfile: join(outDir, 'client.js'),
      logLevel: 'warning',
    });
  } finally {
    await rm(shimPath, { force: true });
  }
}

/**
 * Expected `RouteManifest` schema version — must match
 * `pledgepack_core::PLEDGESTACK_MANIFEST_SCHEMA_VERSION` /
 * `RouteManifest::SCHEMA_VERSION` on the Rust side (see
 * `crates/adapter-pledgestack/src/lib.rs` and `crates/core/src/lib.rs` in
 * the pledgepack repo). There is no automated cross-repo check keeping this
 * in sync (see goal 87) — bump this by hand when that constant bumps.
 * PRODUCTION-READINESS-100.md goal 81.
 */
// EXPECTED_MANIFEST_SCHEMA_VERSION lives in ./manifest (imported above).

/**
 * Loads and caches the route manifest. The manifest is read from disk once
 * and cached by mtime — if the file changes (e.g. after a rebuild), the cache
 * is invalidated and the manifest is re-read. This avoids sync `readFileSync`
 * on every production request.
 *
 * Goal 82: previously a bare `JSON.parse` with a silent catch-all fallthrough
 * to `null` on *any* failure — a malformed-but-present manifest (partial
 * write mid-build, corrupted file, or a genuinely incompatible schema from a
 * future PledgePack version) looked identical to "manifest doesn't exist
 * yet," silently falling through to resolveProductionPath's weaker
 * path-guessing strategies instead of surfacing the real problem. Now
 * validates the parsed shape and the schema version explicitly, logging a
 * specific warning for each distinct failure mode instead of staying silent.
 */
function loadManifest(manifestPath: string): Array<{ file?: string }> | null {
  if (!existsSync(manifestPath)) return null;
  try {
    const stat = statSync(manifestPath);
    if (cachedManifest && cachedManifest.manifestPath === manifestPath && cachedManifest.mtime === stat.mtimeMs) {
      return cachedManifest.routes;
    }

    let raw: string;
    try {
      raw = readFileSync(manifestPath, 'utf-8');
    } catch (err) {
      console.warn(`[pledgepack] Could not read route manifest at ${manifestPath}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }

    let manifest: unknown;
    try {
      manifest = JSON.parse(raw);
    } catch (err) {
      console.warn(
        `[pledgepack] Route manifest at ${manifestPath} is not valid JSON ` +
          `(${err instanceof Error ? err.message : String(err)}) — falling back to path-guessing. ` +
          `This usually means the manifest was read mid-write; if it persists, re-run "pledge build".`,
      );
      return null;
    }

    if (typeof manifest !== 'object' || manifest === null) {
      console.warn(`[pledgepack] Route manifest at ${manifestPath} is not a JSON object — falling back to path-guessing.`);
      return null;
    }
    const m = manifest as Record<string, unknown>;

    const schemaVersion = typeof m.schema_version === 'number' ? m.schema_version : 0;
    if (schemaVersion === 0) {
      console.warn(
        `[pledgepack] Route manifest at ${manifestPath} has no schema_version field — it was likely ` +
          `generated by a PledgePack version older than the one this document's goal 81 shipped in. ` +
          `Proceeding, but consider upgrading PledgePack.`,
      );
    } else if (schemaVersion > EXPECTED_MANIFEST_SCHEMA_VERSION) {
      console.warn(
        `[pledgepack] Route manifest at ${manifestPath} has schema_version ${schemaVersion}, newer than ` +
          `this adapter understands (${EXPECTED_MANIFEST_SCHEMA_VERSION}) — proceeding anyway (unknown fields ` +
          `are ignored below), but you should upgrade bundler-pledgepack to match your PledgePack version.`,
      );
    } else if (schemaVersion < EXPECTED_MANIFEST_SCHEMA_VERSION) {
      console.warn(
        `[pledgepack] Route manifest at ${manifestPath} has schema_version ${schemaVersion}, older than ` +
          `this adapter expects (${EXPECTED_MANIFEST_SCHEMA_VERSION}) — your PledgePack binary may be out of date.`,
      );
    }

    const frontend = Array.isArray(m.frontend) ? m.frontend : [];
    const api = Array.isArray(m.api) ? m.api : [];
    const backend = Array.isArray(m.backend) ? m.backend : [];
    if (!Array.isArray(m.frontend) || !Array.isArray(m.api) || !Array.isArray(m.backend)) {
      console.warn(
        `[pledgepack] Route manifest at ${manifestPath} is missing one or more of the expected ` +
          `frontend/api/backend array fields — treating missing fields as empty rather than failing outright.`,
      );
    }
    // Entries with unsafe `file` paths are dropped before they can reach a
    // join() — a tampered manifest is attacker-writable build output.
    const routes: Array<{ file?: string }> = [...frontend, ...api, ...backend].filter(
      (r): r is { file?: string } => typeof r === 'object' && r !== null && (!('file' in r) || isSafeManifestFile((r as { file?: unknown }).file)),
    );

    cachedManifest = { routes, manifestPath, mtime: stat.mtimeMs };
    return routes;
  } catch (err) {
    console.warn(`[pledgepack] Unexpected error loading route manifest at ${manifestPath}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * Probes whether `port` on `hostname` is free by briefly binding to it.
 * Goal 80: previously the only signal a port conflict gave was
 * waitForServer's generic 5s "did not start" timeout.
 */
function checkPortAvailable(hostname: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const tester = createNetServer();
    tester.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        reject(
          new Error(
            `Port ${port} on ${hostname} is already in use — is another dev server (or a previous ` +
              `PledgePack instance that didn't shut down cleanly) still running on it?`,
          ),
        );
      } else {
        // Some other bind error (e.g. EACCES on a privileged port, or a
        // permissions/firewall quirk) — don't block startup on a probe
        // failure that isn't actually "something else owns this port"; let
        // the real spawn attempt surface it if it's a real problem.
        resolve();
      }
    });
    tester.once('listening', () => {
      tester.close(() => resolve());
    });
    tester.listen(port, hostname);
  });
}

/**
 * Goal 79: waits for the dev server to respond, distinguishing *why* each
 * attempt failed instead of treating every connection error identically.
 * `getStartupFailure` lets the caller inject "the process already died" as
 * an immediate failure instead of retrying uselessly until the timeout.
 */
export function waitForServer(
  hostname: string,
  port: number,
  timeoutMs: number,
  getStartupFailure?: () => Error | null,
): Promise<void> {
  const startTime = Date.now();
  let lastErrorCode: string | undefined;
  return new Promise((resolve, reject) => {
    function attempt() {
      const startupFailure = getStartupFailure?.();
      if (startupFailure) {
        reject(startupFailure);
        return;
      }
      if (Date.now() - startTime > timeoutMs) {
        const reasonSuffix =
          lastErrorCode === 'ECONNREFUSED'
            ? ' (connection was refused the whole time — the process is running but never opened the port; check its own logs for a startup error)'
            : lastErrorCode === 'ECONNRESET'
              ? ' (connection was reset — the server may be crashing shortly after each connection attempt)'
              : lastErrorCode
                ? ` (last error: ${lastErrorCode})`
                : '';
        reject(new Error(`PledgePack dev server did not start within ${timeoutMs}ms${reasonSuffix}`));
        return;
      }
      const req = httpRequest(`http://${hostname}:${port}/__pledge_router`, { method: 'GET', timeout: 1000 }, (res: import('node:http').IncomingMessage) => {
        const schemaVersion = res.headers['x-pledgepack-schema-version'];
        if (schemaVersion !== undefined) {
          const parsed = Array.isArray(schemaVersion) ? schemaVersion[0] : schemaVersion;
          const versionNum = Number(parsed);
          if (Number.isFinite(versionNum) && versionNum !== EXPECTED_MANIFEST_SCHEMA_VERSION) {
            console.warn(
              `[pledgepack] Dev server reports schema version ${versionNum}, this adapter expects ` +
                `${EXPECTED_MANIFEST_SCHEMA_VERSION} — PledgePack binary and bundler-pledgepack package ` +
                `versions may be mismatched.`,
            );
          }
        }
        res.destroy();
        resolve();
      });
      req.on('error', (err: NodeJS.ErrnoException) => {
        lastErrorCode = err.code;
        setTimeout(attempt, 200);
      });
      req.on('timeout', () => { req.destroy(); setTimeout(attempt, 200); });
      req.end();
    }
    attempt();
  });
}

/**
 * Goal 84: `proc.kill()` alone (the previous implementation) sends SIGTERM
 * and returns immediately without confirming the process actually exited —
 * a hung or slow-to-shutdown PledgePack process would be silently left
 * running. This waits for the real 'exit' event, escalating to SIGKILL if
 * the process hasn't exited within `gracefulTimeoutMs`.
 */
function stopProcessGracefully(proc: ChildProcess, gracefulTimeoutMs = 5000): Promise<void> {
  return new Promise((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      // Already exited (e.g. it crashed and the auto-restart handler gave
      // up before stop() was called).
      resolve();
      return;
    }
    const onExit = () => {
      clearTimeout(killTimer);
      resolve();
    };
    proc.once('exit', onExit);
    const killTimer = setTimeout(() => {
      console.warn(`[pledgepack] dev server did not exit within ${gracefulTimeoutMs}ms of SIGTERM — sending SIGKILL`);
      proc.kill('SIGKILL');
    }, gracefulTimeoutMs);
    proc.kill('SIGTERM');
  });
}

export default pledgepackAdapter;

/**
 * `config.alias` as plain-prefix, root-anchored absolute paths: tsconfig-style
 * `@/lib/*` -> `lib/*` becomes `@/lib` -> `<root>/lib`.
 */
export function buildPledgepackAliasMap(config: PledgeConfig): Record<string, string> {
  const alias: Record<string, string> = {};
  for (const [name, target] of Object.entries(config.alias ?? {})) {
    alias[name.replace(/\/\*$/, '')] = join(config.rootDir, target.replace(/\/\*$/, ''));
  }
  return alias;
}

/**
 * The pledgepack binary reads its own config (`pledge.json`), not
 * pledge.config.ts, so `config.alias` would otherwise be ignored by the client
 * build/dev server. When aliases are configured, write a merged config
 * (existing `pledge.json` + `resolve.alias`) into the out dir and return the
 * `--root/--config` flags that point the binary at it. Returns `[]` when there
 * are no aliases, leaving the binary's own config discovery untouched.
 */
export async function pledgepackAliasArgs(config: PledgeConfig): Promise<string[]> {
  const alias = buildPledgepackAliasMap(config);
  if (Object.keys(alias).length === 0) return [];

  let base: Record<string, unknown> = {};
  const userConfigPath = join(config.rootDir, 'pledge.json');
  if (existsSync(userConfigPath)) {
    try {
      base = JSON.parse(readFileSync(userConfigPath, 'utf-8')) as Record<string, unknown>;
    } catch {
      base = {};
    }
  }
  const resolve = (base.resolve && typeof base.resolve === 'object' ? base.resolve : {}) as Record<string, unknown>;
  const merged = {
    ...base,
    resolve: { ...resolve, alias: { ...((resolve.alias as Record<string, string>) ?? {}), ...alias } },
  };

  // Outside the out dir: the file holds absolute paths, and build output
  // must not (reproducible builds, CONTRACT §6–§7).
  const cacheDir = join(config.rootDir, '.pledge-cache');
  await mkdir(cacheDir, { recursive: true });
  const configPath = join(cacheDir, 'pledgepack.alias.config.json');
  await writeFile(configPath, JSON.stringify(merged, null, 2), 'utf-8');
  return ['--root', config.rootDir, '--config', configPath];
}
