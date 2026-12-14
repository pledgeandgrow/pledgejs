import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import {
  startNodeServer,
  loadEnv,
  reportProductionPosture,
  installRuntimeNetworkGuards,
  verifyBuildIntegrity,
  BUILD_INTEGRITY_FILE,
  nodePermissionArgs,
  dependencyReadPaths,
  underNodePermission,
  rateLimitStorePolicy,
  osSandboxProfile,
  osSandboxCommand,
  detectOsSandboxLauncher,
  findOnPath,
  OsSandboxUnavailableError,
  type OsSandboxProfile,
  type RuntimeCsp,
} from 'pledgestack-server';
import { tmpdir } from 'node:os';
import { resolveBundlerAdapter } from '../bundler-resolver';
import { assertEnv, listSecurityOptOuts, type PledgeConfig } from 'pledgestack-shared';

/** Manifest-derived runtime security inputs (CONTRACT §5–§6). */
interface RuntimeSecurity {
  csp: RuntimeCsp;
  capabilities: string[];
  /** Manifest routes with their capabilities (per-route egress, ROADMAP-2 goal 146). */
  routes: Array<{ path: string; file: string; capabilities: string[] }>;
}

/**
 * ROADMAP goal 47: re-executes `pledge start` under Node's permission model
 * with filesystem access limited to the app and its declared paths. Returns
 * true when the child was launched (the caller must stop).
 */
function relaunchUnderPermission(config: PledgeConfig, capabilities: string[]): boolean {
  if (underNodePermission() || process.env.PLEDGE_SANDBOXED === '1') return false;
  if (config.unsafe?.nodePermission === false) return false;
  const entry = process.argv[1];
  let frameworkDir: string | undefined;
  try {
    frameworkDir = dirname(dirname(realpathSync(entry)));
  } catch {
    frameworkDir = undefined;
  }
  const args = nodePermissionArgs({
    rootDir: config.rootDir,
    capabilities,
    // Monorepo/pnpm installs keep dependencies outside the app directory.
    extraRead: [...(frameworkDir ? [frameworkDir] : []), ...dependencyReadPaths(config.rootDir)],
  });
  if (!args) return false;
  console.log(`  → Sandbox: Node permission model (${args.filter((a) => a.startsWith('--allow-fs-write')).length} writable path(s))\n`);
  const child = spawn(process.execPath, [...args, ...process.execArgv, entry, ...process.argv.slice(2)], {
    stdio: 'inherit',
    // jiti's on-disk transform cache would need write access to node_modules.
    env: { ...process.env, PLEDGE_SANDBOXED: '1', JITI_FS_CACHE: 'false' },
  });
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
  return true;
}

/** Inputs for the OS sandbox plan (injectable for tests). */
export interface OsSandboxPlanInput {
  config: Pick<PledgeConfig, 'rootDir' | 'egress'>;
  capabilities: readonly string[];
  port: number;
  platform?: NodeJS.Platform | string;
  which?: (bin: string) => string | null;
  /** The command to re-run inside the sandbox (default: this `pledge start`). */
  program?: string;
  args?: readonly string[];
  frameworkDir?: string;
}

/**
 * ROADMAP goal 48: the profile + launcher command for `pledge start
 * --sandbox` / `sandbox: 'landlock'`. Throws `OsSandboxUnavailableError`
 * (never falls back to running unsandboxed) when the host cannot enforce it.
 */
export function planOsSandbox(input: OsSandboxPlanInput): { profile: OsSandboxProfile; command: string; args: string[] } {
  const launcher = detectOsSandboxLauncher({
    platform: input.platform ?? process.platform,
    which: input.which ?? ((bin) => findOnPath(bin)),
  });
  const profile = osSandboxProfile({
    rootDir: input.config.rootDir,
    capabilities: input.capabilities,
    port: input.port,
    tmpDir: tmpdir(),
    extraRead: input.frameworkDir ? [input.frameworkDir] : [],
    egressAllow: input.config.egress?.allow,
  });
  const program = input.program ?? process.execPath;
  const args = input.args ?? [...process.execArgv, process.argv[1], ...process.argv.slice(2)];
  return { profile, ...osSandboxCommand(profile, launcher, program, args) };
}

/** Re-executes `pledge start` inside the OS sandbox. Returns true when launched. */
function relaunchInOsSandbox(config: PledgeConfig, capabilities: string[], port: number): boolean {
  if (process.env.PLEDGE_OS_SANDBOXED === '1') return false;
  let frameworkDir: string | undefined;
  try {
    frameworkDir = dirname(dirname(realpathSync(process.argv[1])));
  } catch {
    frameworkDir = undefined;
  }
  let plan;
  try {
    plan = planOsSandbox({ config, capabilities, port, frameworkDir });
  } catch (err) {
    if (err instanceof OsSandboxUnavailableError) {
      console.error(`\n  ✖ ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
  const { profile, command, args } = plan;
  console.log(
    `  → Sandbox: ${command.split('/').pop()} (Landlock) — ${profile.fs.write.length} writable path(s), ` +
      `${profile.net.unrestricted ? 'any outbound port' : `outbound TCP ${profile.net.connectTcp.join(', ') || 'none'}`}\n`,
  );
  const child = spawn(command, args, {
    stdio: 'inherit',
    env: { ...process.env, PLEDGE_OS_SANDBOXED: '1', JITI_FS_CACHE: 'false' },
  });
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
  return true;
}

/**
 * Starts the production server.
 *
 * For the default 'pledgepack' bundler, tries PledgePack's Rust production
 * server (`pledge serve`) first — it's an Axum/Hyper-based HTTP server with
 * high throughput, gzip/brotli compression, and static file serving.
 *
 * For other bundlers (vite) or when the PledgePack binary
 * is not available, falls back to PledgeStack's Node.js server with the
 * configured bundler adapter for module resolution.
 */
/**
 * Checks the build output against `__pledge__/build-integrity.json`
 * (ROADMAP-2 goal 153). Returns false when serving must not start.
 */
export function startupVerification(config: Pick<PledgeConfig, 'rootDir' | 'outDir' | 'security'>, requested: boolean, log = console): boolean {
  const outAbs = join(config.rootDir, config.outDir);
  const hasRecord = existsSync(join(outAbs, BUILD_INTEGRITY_FILE));
  if (!requested && !(config.security === 'strict' && hasRecord)) return true;
  const report = verifyBuildIntegrity(outAbs);
  if (!report.ok) {
    log.error('\n  ✖ Build output failed verification — refusing to serve:\n');
    for (const e of report.errors.slice(0, 50)) log.error(`    - ${e}`);
    if (report.errors.length > 50) log.error(`    … and ${report.errors.length - 50} more`);
    log.error('\n  Redeploy the output of "pledge build".\n');
    return false;
  }
  log.log(`  ✓ Build verified: ${report.signed ? 'signed record, ' : ''}every file matches its integrity record\n`);
  return true;
}

export async function startCommand(options: { port?: number; hostname?: string; static?: boolean; sandbox?: boolean; verify?: boolean } = {}): Promise<void> {
  const { loadConfig } = await import('../config-loader');
  let config;
  try {
    config = await loadConfig();
  } catch (err) {
    console.error('\n  ✖ Failed to load configuration:\n');
    console.error(`    ${err}\n`);
    process.exit(1);
  }

  const port = options.port ?? 3000;
  const hostname = options.hostname ?? 'localhost';

  loadEnv(config.rootDir, 'production');

  // `pledge start` is production context by definition — default NODE_ENV so
  // error pages and security checks don't fall back to dev behavior.
  process.env.NODE_ENV ||= 'production';

  // Fail-loud on production-unsafe config (disabled CSRF/headers, wildcard
  // CORS with credentials, …). Warnings only — never blocks startup.
  reportProductionPosture(config);

  // Validate required env vars before starting — fail fast with a clear error
  // instead of crashing at the first request that needs a missing var (#49).
  if (config.envSchema) {
    try {
      assertEnv(config.envSchema);
    } catch (err) {
      console.error('\n  ✖ Environment validation failed:\n');
      console.error(`    ${err}\n`);
      process.exit(1);
    }
  }

  if (process.env.PLEDGE_SANDBOXED !== '1') console.log('\n  PledgeStack — Starting production server...\n');

  // ROADMAP-2 goal 153: `--verify` (and strict mode, when the build wrote a
  // record) re-hashes the build output before anything is served.
  if (process.env.PLEDGE_SANDBOXED !== '1' && !startupVerification(config, options.verify === true)) process.exit(1);

  // ROADMAP goal 51: every disabled protection is said out loud at startup.
  if (process.env.PLEDGE_SANDBOXED !== '1') {
    for (const optOut of listSecurityOptOuts(config)) console.warn(`  ⚠ security opt-out: ${optOut}`);
  }

  // ROADMAP goal 77: production rate limiting needs a shared store.
  const rlPolicy = rateLimitStorePolicy(config);
  if (rlPolicy.level === 'error') {
    console.error(`\n  ✖ ${rlPolicy.message}\n`);
    process.exit(1);
  } else if (rlPolicy.level === 'warn' && process.env.PLEDGE_SANDBOXED !== '1') {
    console.warn(`  ⚠ ${rlPolicy.message}`);
  }

  const bundlerName = config.bundler ?? 'pledgepack';
  const runtime: RuntimeSecurity = { csp: {}, capabilities: [], routes: [] };

  // For pledgepack, try the native Rust production server first — but only
  // when the app has no API routes: `pledge serve` is a static file server
  // and cannot execute route handlers.
  if (bundlerName === 'pledgepack') {
    const { resolveBinary, runPledgepack, validateManifestFile } = await import('pledgestack-bundler-pledgepack');
    // Only `--static` serves through the binary. Resolving it otherwise would
    // probe files outside the app root, which the Node permission sandbox
    // (rightly) refuses in the relaunched process.
    const binary = options.static ? resolveBinary() : null;

    // Validate the build manifest before serving anything. `.pledge/` is
    // build output a compromised dependency or npm lifecycle script could
    // have tampered with — a corrupt manifest is served fail-closed; a
    // missing one (older/stale build) degrades to path-guessing with a loud
    // warning. Signature verification rides PP-10 — not yet emitted.
    const manifestPath = join(config.rootDir, config.outDir, '__pledge_ps_manifest.json');
    if (existsSync(manifestPath)) {
      const v = validateManifestFile(manifestPath, { strict: true });
      if (process.env.PLEDGE_SANDBOXED !== '1') for (const w of v.warnings) console.warn(`  ⚠ manifest: ${w}`);
      if (!v.ok) {
        console.error('\n  ✖ PledgePack route manifest failed validation — refusing to serve:\n');
        for (const e of v.errors) console.error(`    - ${e}`);
        console.error('\n  The build output may be corrupt or tampered with. Re-run "pledge build".\n');
        process.exit(1);
      }
      const { manifestCspSources, manifestCapabilities } = await import('pledgestack-bundler-pledgepack');
      const m = v.manifest as unknown as Parameters<typeof manifestCspSources>[0] & Parameters<typeof manifestCapabilities>[0];
      const sources = manifestCspSources(m);
      runtime.csp = { scriptHashes: sources.scriptHashes, styleHashes: sources.styleHashes };
      runtime.capabilities = manifestCapabilities(m);
      runtime.routes = (m.routes ?? []).map((r) => ({ path: r.path, file: r.file, capabilities: [...(r.capabilities ?? [])] }));
    } else if (config.security === 'strict') {
      console.error('\n  ✖ No __pledge_ps_manifest.json in the build output — security: \'strict\' requires a manifest v2 build.\n');
      process.exit(1);
    } else {
      console.warn('  ⚠ No __pledge_ps_manifest.json in the build output — module resolution will');
      console.warn('    fall back to path-guessing. Re-run "pledge build" with a current PledgePack.\n');
    }

    let hasApiRoutes = false;
    try {
      const { scanAppDir, resolveRoutes } = await import('pledgestack-core');
      const appPath = join(config.rootDir, config.appDir);
      if (existsSync(appPath)) {
        const routes = resolveRoutes(await scanAppDir(appPath), config);
        hasApiRoutes = routes.some((r) => r.mode === 'api');
      }
    } catch {
      // Scan failure shouldn't block startup — assume API routes may exist
      hasApiRoutes = true;
    }

    // Decision (ROADMAP goals 46–47): the Node server is the default — it
    // owns the security headers, CSP/Trusted Types, egress allowlist and the
    // Node permission sandbox. PledgePack's static server is opt-in (--static)
    // for apps without server routes.
    if (!options.static) {
      // Node server below.
    } else if (binary && hasApiRoutes) {
      console.log('  → API routes detected — using Node.js server (PledgePack serve is static-only)\n');
    } else if (binary) {
      console.log('  → Using PledgePack Rust production server (axum/hyper)\n');
      await runPledgepack([
        'serve',
        '--port', String(port),
        '--host', hostname,
        '--out-dir', config.outDir,
      ]);
      return;
    } else {
      console.warn('  ⚠ PledgePack binary not found — falling back to Node.js server');
      console.warn('  For best performance, install pledgepack: npm install pledgepack\n');
    }
  } else {
    console.log(`  → Using ${bundlerName} bundler with Node.js server\n`);
  }

  // ROADMAP goal 48: optional OS sandbox (Linux Landlock via landrun/bwrap).
  if ((options.sandbox === true || config.sandbox === 'landlock') && relaunchInOsSandbox(config, runtime.capabilities, port)) return;

  if (relaunchUnderPermission(config, runtime.capabilities)) return;

  // ROADMAP goal 46: outbound requests limited to declared hosts, on top of
  // the SSRF guard (ROADMAP-2 goal 147, on by default).
  const guards = installRuntimeNetworkGuards({
    capabilities: runtime.capabilities,
    egress: config.egress,
    ssrf: config.ssrf,
    unsafe: config.unsafe,
    selfHosts: [`localhost:${port}`, `127.0.0.1:${port}`, `${hostname}:${port}`],
    routes: runtime.routes,
    rootDir: config.rootDir,
    onDeny: (host) => console.warn(`  ⚠ egress blocked: ${host} (not a declared net:<host> capability)`),
  });
  if (guards.ssrf) console.log('  → SSRF guard: server fetch refuses private, loopback and link-local addresses\n');
  if (guards.egress.enforce) {
    console.log(`  → Egress allowlist: ${guards.egress.allow.length ? guards.egress.allow.join(', ') : '(no outbound hosts)'}\n`);
  }

  // Resolve the adapter for module loading
  const adapter = await resolveBundlerAdapter(bundlerName);

  startNodeServer({
    config,
    port,
    hostname,
    isDev: false,
    adapter,
    runtimeCsp: runtime.csp,
  });
}
