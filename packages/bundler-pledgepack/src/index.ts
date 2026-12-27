import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { dirname, join, extname, relative } from 'node:path';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { FILE_CONVENTIONS, PRECOMPILED_CSS_DIR, compileMDX, findMiddlewareFile } from 'pledgestack-shared';
import type {
  BundlerAdapter,
  BuildResult,
  DevServerHandle,
  DevServerOptions,
  TransformOptions,
  TransformResult,
} from 'pledgestack-shared';
import type { PledgeConfig } from 'pledgestack-shared';
import { CONTRACT_V3_PLEDGEPACK_VERSION, pledgepackBinaryVersion, resolveBinary, runPledgepack, usesContractV3 } from './binary-resolver';
import { planClientEntries, writeClientEntries } from './entries';
import { planStyleEntries, writeStyleEntries, type StyleEntryPlan } from './style-entries';
import { devRouteAssetsFromPlan, routeAssetsFromManifest, writeDevRouteAssets, writeRouteAssets } from './route-assets';
import { LATEST_MANIFEST_SCHEMA_VERSION, validateManifestFile, type ManifestV3 } from './manifest';
export { resolveBinary, runPledgepack };
import { EXPECTED_MANIFEST_SCHEMA_VERSION, isSafeManifestFile, resolveContained } from './manifest';
export { LATEST_MANIFEST_SCHEMA_VERSION, type ManifestV3, type ManifestEntryV3, type ManifestRouteV3 } from './manifest';
export { EXPECTED_MANIFEST_SCHEMA_VERSION, isSafeManifestFile, resolveContained, validateManifestFile, validateRouteManifest } from './manifest';
import { bundlerHostname, probePort, startOnBundlerPort } from 'pledgestack-shared';
import { openDevSession } from './dev-sessions';
import { contractArgs, createBuildPolicy, createBuildPolicyV2, writeBuildPolicy, writeBuildPolicyV2 } from './policy';
import { PledgepackDiagnosticsError, formatDiagnostics, readDiagnostics } from './diagnostics';
export * from './policy';
export * from './diagnostics';
export { manifestCapabilities, manifestCspSources, MANIFEST_TRUSTED_KEYS_ENV, canonicalJson } from './manifest';
export type { ManifestV2, ManifestRouteV2, ManifestClientAsset, ManifestValidation } from './manifest';
export { MIN_PLEDGEPACK_VERSION } from './binary-resolver';
export { pledgepackBinaryVersion, usesContractV3, CONTRACT_V3_PLEDGEPACK_VERSION } from './binary-resolver';
export { planClientEntries, writeClientEntries, toPledgepackPath, readHydrationMode, islandImports, GEN_CLIENT_DIR, DEFAULT_CLIENT_MODULE, DEFAULT_SPROUT_MODULE, type ClientEntryPlan, type PageEntryPlan, type PolicyEntry, type HydrationMode, type EntryKind } from './entries';
export { routeAssetsFromManifest, writeRouteAssets, clientFileUrl, ROUTE_ASSETS_FILE, type RouteAssets, type PageAssets, type AssetRef } from './route-assets';
export { devRouteAssetsFromPlan, writeDevRouteAssets, DEV_ROUTE_ASSETS_FILE, type DevRouteAssets, type DevPageAssets } from './route-assets';
export { securityPanelData, scanRouteSource, collectRouteSecurityFacts, grantedCapabilities, devSecurityPanel, type RouteSecurityFacts, type RouteSecurityPanel, type DevSecurityPanel } from './security-panel';
import { devSecurityPanel } from './security-panel';
import { attachCrashHandler } from './dev-restart';
import { collectRouteCapabilities } from './policy';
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
 * CONTRACT-V3 §6 `dev.allowed_hosts`: the hosts pledgepack's dev server
 * accepts (port ignored). The browser talks to pledgejs's server, whose
 * proxy forwards the browser's `Host`, so the bind hostname is added unless
 * it is a wildcard address.
 */
export function devAllowedHosts(hostname?: string, named: string[] = []): string[] {
  // The bundler compares whole names; `*.example.com` reaches it through the app's own server.
  const hosts = [...new Set(['localhost', '127.0.0.1', ...named.filter((n) => !n.includes('*')).map((n) => n.toLowerCase())])];
  const h = (hostname ?? '').replace(/^\[|\]$/g, '').toLowerCase();
  if (h && h !== '0.0.0.0' && h !== '::' && !hosts.includes(h)) hosts.push(h);
  return hosts;
}

/**
 * ROADMAP-2 goals 113/114/119: `pledge dev` runs pledgepack's dev server on a
 * CONTRACT-V3 policy v2. Generates the same client entries as `pledge build`
 * (so dev loads what production loads), writes the policy with the `dev`
 * block (live diagnostics, Fast Refresh, allowed hosts) and the dev route
 * table the server injects into HTML. Returns the global flags.
 */
export function prepareDevPolicyArgs(config: PledgeConfig, opts: { hostname?: string } = {}): string[] {
  const root = config.rootDir;
  const plan = planClientEntries(root, config.appDir, { defaultHydration: config.hydration, render: config.render });
  writeClientEntries(root, plan);
  const policy = createBuildPolicyV2(config, { dev: true, entries: plan.entries, allowedHosts: devAllowedHosts(opts.hostname, config.allowedHosts) });
  const policyPath = writeBuildPolicyV2(root, policy);
  writeDevRouteAssets(root, devRouteAssetsFromPlan(plan, { fastRefresh: policy.dev.fast_refresh }));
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
let cachedManifest: { routes: Array<{ file?: string }>; serverEntries: Record<string, string>; manifestPath: string; mtime: number } | null = null;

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

  securityPanel(config: PledgeConfig) {
    const root = config.rootDir;
    const plan = planClientEntries(root, config.appDir, { defaultHydration: config.hydration, render: config.render });
    return devSecurityPanel({
      rootDir: root,
      appDir: config.appDir,
      outDir: config.outDir,
      pages: plan.pages,
      declaredCapabilities: collectRouteCapabilities(root, config.appDir),
    });
  },

  async build(config: PledgeConfig): Promise<BuildResult> {
    const start = Date.now();
    try {
      await removeDevTransformCaches(config.rootDir);
      // CONTRACT-V3: pledgepack >= 0.5.0 builds the client (per-route and
      // island entries) and the server modules from a v2 policy.
      const binary = resolveBinary();
      const version = pledgepackBinaryVersion(binary);
      if (version && !usesContractV3(binary)) {
        throw new Error(
          `pledgepack ${version} is too old: pledgestack builds need pledgepack >= ${CONTRACT_V3_PLEDGEPACK_VERSION} ` +
            '(CONTRACT-V3: policy v2, route manifest v3). Upgrade pledgepack or point PLEDGEPACK_BINARY at a newer binary.',
        );
      }
      return await buildContractV3(config, start);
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
    const hostname = bundlerHostname(options.hostname);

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

    const aliasArgs = await pledgepackAliasArgs(config);
    // Dev app transforms from an earlier session would enter the policy
    // graph; those of a session that still runs are in use.
    const session = openDevSession(config.rootDir);
    if (session.alone) await removeDevTransformCaches(config.rootDir);
    const globalArgs = [...prepareDevPolicyArgs(config, { hostname: options.hostname }), ...aliasArgs];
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
    const startOn = async (port: number): Promise<DevServerHandle> => {
      const spawnArgs = [...globalArgs, 'dev', '--port', String(port), '--host', hostname];
      const spawnQuiet = () => {
        const child = spawn(binary, spawnArgs, spawnOpts);
        forwardFiltered(child.stdout, process.stdout);
        forwardFiltered(child.stderr, process.stderr);
        return child;
      };

      let proc = spawnQuiet();
      let stopped = false;
      const restartState = { restarts: 0 };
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
          waitForServer(hostname, port, 5000, () => startupFailure, devToken),
          startupFailurePromise.then(() => {
            throw startupFailure ?? new Error('PledgePack dev server failed to start');
          }),
        ]);
      } catch (err) {
        await stopProcessGracefully(proc);
        // It ends when it cannot bind: say so when the port has an owner now.
        await probePort(hostname, port);
        throw err;
      } finally {
        // These handlers were only for detecting a *startup* failure; once
        // we're past startup (success or failure) the crash-handling below
        // takes over instead.
        proc.off('error', startupHandlers.onSpawnError);
        proc.off('exit', startupHandlers.onEarlyExit);
      }

      // Goal 83: bounded auto-restart after a post-startup crash; respawned
      // children get an 'error' listener too (see dev-restart.ts).
      attachCrashHandler(proc, {
        stopped: () => stopped,
        respawn: () => (proc = spawnQuiet()),
        maxRestarts: MAX_RESTARTS,
        state: restartState,
      });

      // `process.exit` (the app's port is taken) must not leave it behind.
      const killOnExit = () => void proc.kill();
      process.once('exit', killOnExit);

      return {
        port,
        hostname,
        async stop() {
          stopped = true;
          process.off('exit', killOnExit);
          await stopProcessGracefully(proc);
          session.close();
        },
      };
    };
    try {
      return await startOnBundlerPort({ hostname, configured: options.bundlerPort, appPort: options.port }, startOn);
    } catch (err) {
      session.close();
      throw err;
    }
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
      options.render,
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
    // Strategy 0 (CONTRACT-V3 §4): the module pledgepack built for this file.
    const serverEntries = cachedManifest?.manifestPath === manifestPath ? cachedManifest.serverEntries : undefined;
    if (manifest && serverEntries) {
      const projectRel = relative(config.rootDir, sourcePath).split(/[\\/]/).join('/');
      const file = serverEntries[serverEntryId(projectRel)];
      if (file) {
        const out = resolveContained(join(config.rootDir, config.outDir), file);
        if (out && existsSync(out)) return out;
      }
    }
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
 * (`instrumentation.ts`, `feed.ts`, `robots.ts`, `sitemap.ts`).
 */
const SERVER_ENTRY_NAMES = new Set<string>([
  ...Object.keys(FILE_CONVENTIONS),
  'instrumentation',
  'feed',
  'robots',
  'sitemap',
]);

/** Extensions that can carry a server entry module. */
const SERVER_ENTRY_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.mdx',
]);

/**
 * Recursively collects server build entries under the app directory — route
 * convention files ONLY, a real entry graph. Non-convention files
 * (co-located components, utils, `*.test.*`, `*.d.ts`) are deliberately not
 * entries: pledgepack pulls them into each entry's bundle through the import
 * graph, and the module loader never resolves a helper file to a standalone
 * output. Previously every source file under app/ was compiled as its own
 * entry — a wasted bundling pass per helper that also emitted orphaned
 * `server/*.js` artifacts nothing routes to. (`page.d.ts` → base `page.d`,
 * `error.test.ts` → `error.test`, so declarations and tests are excluded
 * for free by the convention check.)
 */
export async function collectServerEntryFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  if (!existsSync(dir)) return files;
  const isCodeRoute = (name: string) => /^(page|route)\.(tsx|ts|jsx|js)$/.test(name);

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
        // `page.mdx` is a page where no code file is; other names are content.
        if (ext === '.mdx' && (entry.name !== 'page.mdx' || entries.some((e) => isCodeRoute(e.name)))) continue;
        if (SERVER_ENTRY_NAMES.has(entry.name.slice(0, -ext.length))) {
          files.push(fullPath);
        }
      }
    }
  }

  await walk(dir);
  return files;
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

/** Extensions pledgejs compiles itself before bundling (MDX → plain JS). */
const TRANSFORM_FIRST_EXTS = new Set(['.mdx']);

/** Where generated server entries live (CONTRACT-V3 §2 allows generated `server.entries` files). */
export const GEN_SERVER_DIR = '.pledge/gen/server';

/**
 * Compiles an `.mdx` route module (project-relative path) to plain JS under
 * `.pledge/gen/server/` and returns the generated file's project-relative
 * path — the `server.entries` file pledgepack builds (goal 109).
 */
export async function writeGeneratedServerModule(rootDir: string, projectRelFile: string, render?: PledgeConfig['render']): Promise<string> {
  const source = await readFile(join(rootDir, projectRelFile), 'utf-8');
  const name = projectRelFile.split('/').pop()!.replace(/\.mdx$/, '');
  const rel = `${GEN_SERVER_DIR}/${projectRelFile}.js`;
  const abs = join(rootDir, rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, compileMDX(source, name, render));
  return rel;
}

/**
 * Server entry id for a project-relative module (CONTRACT-V3 §2 `server`).
 * Component conventions are `server:route:` (route hydration imports them,
 * which PP-BND-002 allows); route handlers are `server:api:`; anything else
 * (head, metadata images, instrumentation) is `server:module:`.
 */
export function serverEntryId(projectRelFile: string): string {
  const base = projectRelFile.split('/').pop()!.replace(/\.[^.]+$/, '');
  if (base === 'route') return `server:api:${projectRelFile}`;
  if (CLIENT_ROUTE_CONVENTIONS.has(base)) return `server:route:${projectRelFile}`;
  return `server:module:${projectRelFile}`;
}

/** Packages a pledgepack server bundle must import at run time instead of bundling. */
export function serverExternals(rootDir: string): string[] {
  let deps: string[] = [];
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf-8')) as { dependencies?: Record<string, string> };
    deps = Object.keys(pkg.dependencies ?? {});
  } catch {
    // no package.json — framework externals only
  }
  // One React and one copy of the framework's request context: the server
  // renderer and the route modules must share them.
  const framework = ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/server', 'react-dom/client', 'pledgestack'];
  return [...new Set([...framework, ...deps])].sort();
}

/** Where the stylesheets are built, before the build proper. */
const STYLES_OUT_DIR = '.pledge-cache/styles';

/**
 * Builds the style entries (`style-entries.ts`) in a run of their own: in the
 * client build each stylesheet they share with a page that hydrates would
 * become one more script for that page to load.
 */
async function buildStyles(config: PledgeConfig, styles: StyleEntryPlan): Promise<{ dir: string; files: string[]; css: Record<string, string[]>; integrity: Record<string, string> }> {
  const root = config.rootDir;
  const dir = join(root, STYLES_OUT_DIR);
  // The last run's output stays: pledgepack replaces it, or keeps it when
  // nothing changed.
  writeStyleEntries(root, styles);
  const policyPath = writeBuildPolicyV2(root, createBuildPolicyV2(config, { entries: styles.entries }));
  await runPledgepack([...contractArgs(policyPath), ...(await pledgepackAliasArgs(config)), 'build', '--out-dir', STYLES_OUT_DIR], {
    env: securityPresetEnv(config),
    cwd: root,
  });
  const checked = validateManifestFile(join(dir, '__pledge_ps_manifest.json'), { strict: true });
  if (!checked.ok || !checked.manifest) throw new Error(`pledgepack manifest of the stylesheets rejected: ${checked.errors.join('; ')}`);
  const manifest = checked.manifest as unknown as ManifestV3;
  const css = Object.fromEntries(Object.entries(manifest.entries).map(([id, e]) => [id, e.css]));
  const sent = [...new Set([...Object.values(css).flat(), ...(manifest.assets ?? []).map((a) => a.file)])];
  const integrity = Object.fromEntries(sent.map((file) => [file, `sha384-${createHash('sha384').update(readFileSync(join(dir, file))).digest('base64')}`]));
  const files = sent.flatMap((file) => [file, `${file}.br`, `${file}.gz`]).filter((file) => existsSync(join(dir, file)));
  return { dir, files, css, integrity };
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
    render: config.render,
  });
  writeClientEntries(root, plan);
  const styles = planStyleEntries(root, config.appDir, plan, buildPledgepackAliasMap(config));
  const styleBuild = styles.entries.length > 0 ? await buildStyles(config, styles) : null;
  const appAbs = join(root, config.appDir);
  const serverFiles = (await collectServerEntryFiles(appAbs)).map((f) => relative(root, f).split(/[\\/]/).join('/'));
  // The app's middleware, also outside the app folder or under another name.
  const middleware = findMiddlewareFile(config, (file) => existsSync(join(root, file)));
  if (middleware && !serverFiles.includes(middleware)) serverFiles.push(middleware);
  // Goal 109: every server module goes through pledgepack. An `.mdx` route
  // is compiled to plain JS by pledgejs's MDX compiler first (pledgepack does
  // not parse MDX) and that generated module is the entry; its id stays the
  // `.mdx` file's, so the server resolves it like any other route module.
  const serverEntries = await Promise.all(
    serverFiles.map(async (f) => ({ id: serverEntryId(f), file: TRANSFORM_FIRST_EXTS.has(extname(f)) ? await writeGeneratedServerModule(root, f, config.render) : f })),
  );
  const policy = createBuildPolicyV2(config, {
    entries: plan.entries,
    ...(serverEntries.length
      ? {
          server: {
            entries: serverEntries,
            target: 'node20',
            externals: { auto: true, always: serverExternals(root) },
          },
        }
      : {}),
  });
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
    throw new Error(`pledgepack wrote manifest v${String(checked.manifest.schema_version)}; CONTRACT-V3 requires v3 (pledgepack >= 0.5.0)`);
  }
  if (styleBuild) {
    mkdirSync(join(outAbs, 'client'), { recursive: true });
    for (const file of styleBuild.files) copyFileSync(join(styleBuild.dir, file), join(outAbs, file));
  }
  writeRouteAssets(outAbs, routeAssetsFromManifest(checked.manifest as unknown as ManifestV3, plan, {
    pages: styles.pages,
    documents: styles.documents,
    css: styleBuild?.css ?? {},
    integrity: styleBuild?.integrity ?? {},
  }));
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
    } else if (schemaVersion > LATEST_MANIFEST_SCHEMA_VERSION) {
      console.warn(
        `[pledgepack] Route manifest at ${manifestPath} has schema_version ${schemaVersion}, newer than ` +
          `this adapter understands (${LATEST_MANIFEST_SCHEMA_VERSION}) — proceeding anyway (unknown fields ` +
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

    // CONTRACT-V3 §4 server bundles: id → file under <out>/ (safe paths only).
    const serverEntries: Record<string, string> = {};
    const se = (m.server as { entries?: Record<string, { file?: unknown }> } | undefined)?.entries;
    if (se && typeof se === 'object') {
      for (const [id, e] of Object.entries(se)) {
        if (e && isSafeManifestFile(e.file) && String(e.file).startsWith('server/')) serverEntries[id] = String(e.file);
      }
    }
    cachedManifest = { routes, serverEntries, manifestPath, mtime: stat.mtimeMs };
    return routes;
  } catch (err) {
    console.warn(`[pledgepack] Unexpected error loading route manifest at ${manifestPath}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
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
  /** Sent along; a server that refuses it belongs to another `pledge dev`. */
  token?: string,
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
      const req = httpRequest(`http://${hostname}:${port}/__pledge_router`, { method: 'GET', timeout: 1000, ...(token ? { headers: { 'x-pledge-token': token } } : {}) }, (res: import('node:http').IncomingMessage) => {
        if (token && (res.statusCode === 401 || res.statusCode === 403)) {
          res.destroy();
          lastErrorCode = `HTTP ${res.statusCode}`;
          setTimeout(attempt, 25);
          return;
        }
        const schemaVersion = res.headers['x-pledgepack-schema-version'];
        if (schemaVersion !== undefined) {
          const parsed = Array.isArray(schemaVersion) ? schemaVersion[0] : schemaVersion;
          const versionNum = Number(parsed);
          // The version of the build manifest. Dev never reads one, and the build
          // reads all of these, so only a version outside the range is a mismatch.
          if (Number.isFinite(versionNum) && (versionNum < EXPECTED_MANIFEST_SCHEMA_VERSION || versionNum > LATEST_MANIFEST_SCHEMA_VERSION)) {
            console.warn(
              `[pledgepack] Dev server reports schema version ${versionNum}, this adapter expects ` +
                `${EXPECTED_MANIFEST_SCHEMA_VERSION} to ${LATEST_MANIFEST_SCHEMA_VERSION} — PledgePack binary and bundler-pledgepack package ` +
                `versions may be mismatched.`,
            );
          }
        }
        res.destroy();
        resolve();
      });
      req.on('error', (err: NodeJS.ErrnoException) => {
        lastErrorCode = err.code;
        // Short interval: this wait is on the `pledge dev` startup path (goal 117).
        setTimeout(attempt, 25);
      });
      req.on('timeout', () => { req.destroy(); setTimeout(attempt, 25); });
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
 * build/dev server, and Tailwind stylesheets would be read uncompiled. Write a
 * merged config (existing `pledge.json` + `resolve.alias` +
 * `css.precompiledDir`) and return the `--root/--config` flags that point the
 * binary at it. Returns `[]` when there is nothing to add, leaving the
 * binary's own config discovery untouched.
 */
export async function pledgepackAliasArgs(config: PledgeConfig): Promise<string[]> {
  const alias = buildPledgepackAliasMap(config);
  const precompiled = existsSync(join(config.rootDir, PRECOMPILED_CSS_DIR));
  if (Object.keys(alias).length === 0 && !precompiled) return [];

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
  const css = (base.css && typeof base.css === 'object' ? base.css : {}) as Record<string, unknown>;
  const merged = {
    ...base,
    ...(precompiled ? { css: { precompiledDir: PRECOMPILED_CSS_DIR, ...css } } : {}),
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
