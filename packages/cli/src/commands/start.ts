import { existsSync, mkdirSync, mkdtempSync, openSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { spawn } from 'node:child_process';
import {
  compileSeccompFilter,
  createImageHelper,
  IMAGE_HELPER_ENV,
  seccompArch,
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
  startTracingFromEnv,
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

/** The Node permission flags for serving with these capabilities, or null when the sandbox is off or unavailable. */
function permissionArgs(config: PledgeConfig, capabilities: string[]): string[] | null {
  if (config.unsafe?.nodePermission === false) return null;
  const entry = process.argv[1];
  let frameworkDir: string | undefined;
  try {
    frameworkDir = dirname(dirname(realpathSync(entry)));
  } catch {
    frameworkDir = undefined;
  }
  return nodePermissionArgs({
    rootDir: config.rootDir,
    capabilities,
    // Monorepo/pnpm installs keep dependencies outside the app directory.
    extraRead: [...(frameworkDir ? [frameworkDir] : []), ...dependencyReadPaths(config.rootDir)],
  }) ?? null;
}

/**
 * ROADMAP goal 47: re-executes `pledge start` under Node's permission model
 * with filesystem access limited to the app and its declared paths. Returns
 * true when the child was launched (the caller must stop).
 */
function relaunchUnderPermission(config: PledgeConfig, capabilities: string[]): boolean {
  if (underNodePermission() || process.env.PLEDGE_SANDBOXED === '1') return false;
  const args = permissionArgs(config, capabilities);
  if (!args) return false;
  const entry = process.argv[1];
  const writable = args.filter((a) => a.startsWith('--allow-fs-write=') && !a.endsWith('*')).length;
  console.log(`  → Sandbox: Node permission model (${writable} writable path(s))\n`);
  const images = createImageHelper(config.rootDir);
  const child = spawn(process.execPath, [...args, ...process.execArgv, entry, ...process.argv.slice(2)], {
    // The extra channel carries image jobs: the sandbox refuses the native
    // image library, so this process does that work (see image-helper.ts).
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    // jiti's on-disk transform cache would need write access to node_modules.
    env: { ...process.env, PLEDGE_SANDBOXED: '1', JITI_FS_CACHE: 'false', ...(images ? { [IMAGE_HELPER_ENV]: '1' } : {}) },
  });
  images?.serve(child);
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

/**
 * Makes the folders the app may write in (`fs:write:./data`) before the OS
 * sandbox starts: its launchers refuse a path that does not exist. A name
 * with an extension is a file, and those are left to the app.
 */
export function makeWritableFolders(paths: readonly string[]): string[] {
  const missing = paths.filter((p) => extname(p) === '' && !existsSync(p));
  for (const p of missing) mkdirSync(p, { recursive: true });
  return missing;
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
  const { profile, command } = plan;
  makeWritableFolders(profile.fs.write);
  let { args } = plan;
  // seccomp: bubblewrap loads the compiled deny list from fd 3. landrun has
  // no such option, so there the list is reported as not enforced.
  const stdio: Array<'inherit' | number> = ['inherit', 'inherit', 'inherit'];
  const isBwrap = command.split('/').pop() === 'bwrap';
  const arch = seccompArch();
  let seccompNote = 'seccomp not enforced (landrun has no seccomp option; install bubblewrap or use the systemd unit)';
  if (isBwrap && arch) {
    const filter = compileSeccompFilter(profile.syscalls.deny, arch);
    const file = join(mkdtempSync(join(tmpdir(), 'pledge-seccomp-')), 'filter.bpf');
    writeFileSync(file, filter.bytes, { mode: 0o600 });
    stdio.push(openSync(file, 'r'));
    args = ['--seccomp', '3', ...args];
    seccompNote = `seccomp: ${filter.denied.length} syscalls denied`;
  } else if (isBwrap) {
    seccompNote = `seccomp not enforced (no syscall table for ${process.arch})`;
  }
  console.log(
    `  → Sandbox: ${command.split('/').pop()} (Landlock) — ${profile.fs.write.length} writable path(s), ` +
      `${profile.net.unrestricted ? 'any outbound port' : `outbound TCP ${profile.net.connectTcp.join(', ') || 'none'}`}; ${seccompNote}\n`,
  );
  const child = spawn(command, args, {
    stdio,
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

/**
 * Whether this process checks its build output before serving. The
 * `--reload` supervisor serves nothing (it verifies each release itself); a
 * plain sandbox relaunch was verified by its parent moments ago; every
 * `--reload` worker verifies, since it may be a replacement forked long
 * after the supervisor's check.
 */
export function runsStartupVerification(p: { sandboxed: boolean; worker: boolean; supervisor: boolean }): boolean {
  if (p.supervisor) return false;
  if (p.worker) return true;
  return !p.sandboxed;
}

export async function startCommand(options: { port?: number; hostname?: string; static?: boolean; sandbox?: boolean; verify?: boolean; reload?: boolean; workers?: number; profile?: boolean; seconds?: number } = {}): Promise<void> {
  if (options.profile && (options.static || options.reload || options.sandbox || underNodePermission())) {
    console.error('\n  ✖ --profile measures one plain server process: use it without --static, --reload, --sandbox or Node\'s --permission.\n');
    process.exit(2);
  }
  const { loadConfig } = await import('../config-loader');
  let config;
  try {
    config = await loadConfig();
  } catch (err) {
    console.error('\n  ✖ Failed to load configuration:\n');
    console.error(`    ${err}\n`);
    process.exit(1);
  }
  // Releases (`pledge build --release`): serve the one the pointer names.
  const worker = process.env.PLEDGE_RELOAD_WORKER === '1';
  // The `--reload` supervisor serves nothing itself: it verifies each release
  // before switching (and falls back to the previous one at boot), and each
  // worker verifies its release again, so the checks below are the workers'.
  const supervisor = options.reload === true && !worker;
  if (!process.env.PLEDGE_OUT_DIR) {
    const { readReleasePointer, recordPlainServing } = await import('./release');
    const pointer = readReleasePointer(config.rootDir);
    if (pointer) {
      config = { ...config, outDir: pointer.outDir };
      if (!supervisor) {
        // A plain server keeps this release for its lifetime: pin it for a
        // sandbox relaunch, and record it so `build --release` pruning
        // leaves it alone (removed again on exit).
        process.env.PLEDGE_OUT_DIR = pointer.outDir;
        recordPlainServing(config.rootDir, pointer.outDir);
      }
    }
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
  // record) re-hashes the build output before anything is served. A plain
  // sandbox relaunch skips it (its parent just verified), but a `--reload`
  // worker never does: it may be a replacement forked long after the
  // supervisor's check, for output that changed on disk since.
  if (
    runsStartupVerification({ sandboxed: process.env.PLEDGE_SANDBOXED === '1', worker, supervisor }) &&
    !startupVerification(config, options.verify === true)
  ) {
    process.exit(1);
  }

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
    if (supervisor) {
      // Checked per release, by the supervisor's verify and by each worker.
    } else if (existsSync(manifestPath)) {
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

  // Zero-downtime releases: this process supervises; workers serve.
  if (supervisor) {
    if (options.sandbox === true || config.sandbox === 'landlock') {
      console.error('\n  ✖ --reload cannot run under the OS sandbox yet: run one release per sandboxed process, or drop --sandbox.\n');
      process.exit(1);
    }
    const { startReloadSupervisor } = await import('./reload');
    const pp = await import('pledgestack-bundler-pledgepack');
    const perWorkerLimits = config.rateLimit !== false && !(typeof config.rateLimit === 'object' && config.rateLimit.store?.shared);
    if ((options.workers ?? 1) > 1 && perWorkerLimits) {
      // allowPerProcessStore means "one process": with several workers each
      // counts on its own, so every limit is that many times higher.
      console.warn(`  ⚠ --workers ${options.workers}: rate limits use the per-process memory store, so each worker counts on its own and every limit is ${options.workers}× higher. Use a shared store (sqlRateLimitStore works with the app's own SQLite or Postgres) or --workers 1.`);
    }
    // Each release's own capabilities set its workers' permission sandbox.
    const releaseCapabilities = (outAbs: string): string[] => {
      const manifest = join(outAbs, '__pledge_ps_manifest.json');
      if (!existsSync(manifest)) return [];
      const v = pp.validateManifestFile(manifest, { strict: true });
      return v.ok ? pp.manifestCapabilities(v.manifest as unknown as Parameters<typeof pp.manifestCapabilities>[0]) : [];
    };
    const base = config;
    await startReloadSupervisor({
      rootDir: config.rootDir,
      fallbackOutDir: config.outDir,
      workers: options.workers,
      exec: process.argv[1],
      args: process.argv.slice(2).filter((a) => a !== '--reload' && !a.startsWith('--workers')),
      execArgvFor: (outDir) => {
        const caps = releaseCapabilities(join(base.rootDir, outDir));
        return [...(permissionArgs(base, caps) ?? []), ...process.execArgv];
      },
      verify: (outDir) => startupVerification({ ...base, outDir }, true),
    }).catch((err) => {
      console.error(`\n  ✖ ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
    return;
  }

  if (options.profile) {
    // Node refuses its own profiler inside the permission sandbox. Every
    // other protection stays on, so what is measured is what visitors get.
    console.warn('  ⚠ --profile: the file sandbox is off while recording, because Node.js does not allow its profiler inside it. Do not use this for real traffic.\n');
  }

  // ROADMAP goal 48: optional OS sandbox (Linux Landlock via landrun/bwrap).
  if (!options.profile && !worker && (options.sandbox === true || config.sandbox === 'landlock') && relaunchInOsSandbox(config, runtime.capabilities, port)) return;

  if (!options.profile && relaunchUnderPermission(config, runtime.capabilities)) return;

  // OTEL_EXPORTER_OTLP_ENDPOINT: before the guards, see startTracingFromEnv.
  if (startTracingFromEnv()) console.log('  → Tracing: sent to the OpenTelemetry endpoint from the environment\n');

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

  const server = startNodeServer({
    config,
    port,
    hostname,
    isDev: false,
    adapter,
    runtimeCsp: runtime.csp,
  });

  if (options.profile) {
    const { profileUntilExit } = await import('../profile');
    // From the first request on: start-up would hide what a page costs.
    const record = () => profileUntilExit(config.rootDir, options.seconds);
    if (server.listening) record();
    else server.once('listening', record);
  }
}
