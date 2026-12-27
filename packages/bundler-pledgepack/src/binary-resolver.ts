import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DIAGNOSTICS_EXIT_CODE, PledgepackDiagnosticsError, readDiagnostics } from './diagnostics';

const require = createRequire(import.meta.url);

/**
 * SECURITY-100 H-80 / ROADMAP goal 19 / CONTRACT-V3 §1: minimum pledgepack
 * package version the npm-resolved binary may come from. 0.5.0 is the first
 * release that speaks CONTRACT-V3 (policy v2, manifest v3, per-route and
 * island entries, server bundles). Older releases are refused rather than
 * silently run. `PLEDGEPACK_BINARY` points at a local build instead, such as
 * `pledgepack/target/release/pledge[.exe]`.
 */
export const MIN_PLEDGEPACK_VERSION = '0.5.0';

function versionBelow(version: string, floor: string): boolean {
  const a = version.split('.').map((n) => parseInt(n, 10) || 0);
  const b = floor.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

/**
 * Resolves the native pledgepack binary for the current platform.
 * Checks local binaries and postinstall-downloaded binaries under the
 * resolved `pledgepack` package.
 */
export function resolveBinary(): string | null {
  const platform = process.platform;
  const arch = process.arch;

  // Explicit override — lets users point at a locally-built or newer binary
  // (e.g. when the published binary has a platform-specific bug) without
  // patching node_modules.
  const override = process.env.PLEDGEPACK_BINARY;
  if (override) {
    if (!existsSync(override)) {
      throw new Error(`PLEDGEPACK_BINARY is set to "${override}" but that file does not exist.`);
    }
    // SECURITY-100 G-64: this override bypasses the npm-verified resolution
    // path — surface it loudly, and when PLEDGEPACK_BINARY_SHA256 is set,
    // verify the binary's digest before trusting it (fail closed).
    const expectedSha = process.env.PLEDGEPACK_BINARY_SHA256?.toLowerCase();
    if (expectedSha) {
      const actual = createHash('sha256').update(readFileSync(override)).digest('hex');
      if (actual !== expectedSha) {
        throw new Error(
          `PLEDGEPACK_BINARY sha256 mismatch — expected ${expectedSha}, got ${actual}. ` +
            'Refusing to execute an unverified bundler binary.',
        );
      }
    }
    console.warn(
      `[pledgestack] PLEDGEPACK_BINARY override in use: ${override}` +
        (expectedSha ? ' (sha256 verified)' : ' — set PLEDGEPACK_BINARY_SHA256 to pin its digest'),
    );
    return override;
  }

  // Note: there used to be a lookup here for scoped per-platform packages
  // (`@pledgepack/darwin-arm64` etc.), mirroring the esbuild/swc pattern. That
  // family of packages has never been published — pledgepack ships one
  // package whose postinstall downloads a prebuilt binary from GitHub
  // Releases (see pledgepack/bin/postinstall.js and pledgepack/platforms.json
  // for the full, current platform list) — so the lookup always failed and
  // silently fell through to the logic below. Removed rather than "fixed"
  // (e.g. by adding the missing linux-arm64/win32-arm64 entries) since
  // patching a list for packages that don't exist wouldn't have made binary
  // resolution work on any more platforms. See PRODUCTION-READINESS-100.md
  // goals 8-9.

  // Try resolving via the pledgepack package
  // Use package.json as the entry point since it's always published
  // (index.js may not be included in all published versions)
  const resolvePaths = ['pledgepack/package.json', 'pledgepack'];
  for (const resolvePath of resolvePaths) {
    try {
      const pkgPath = require.resolve(resolvePath);
      const pledgepackDir = dirname(pkgPath);

      // H-80: the npm-verified path is only trustworthy if the package itself
      // is new enough. Read the resolved package's version and refuse floors
      // below MIN_PLEDGEPACK_VERSION — an npm account compromise or stale
      // lockfile could otherwise land a known-vulnerable binary. Tagged so the
      // catch below can rethrow it instead of mistaking it for a resolution
      // miss and continuing to the next (less-verified) path.
      if (resolvePath === 'pledgepack/package.json' || pkgPath.endsWith('package.json')) {
        const pkgVersion = (JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: string }).version;
        if (pkgVersion && versionBelow(pkgVersion, MIN_PLEDGEPACK_VERSION)) {
          throw Object.assign(
            new Error(
              `pledgepack@${pkgVersion} is below the minimum trusted version ${MIN_PLEDGEPACK_VERSION}. ` +
                'Upgrade the pledgepack dependency — refusing to execute a known-vulnerable binary.',
            ),
            { pledgeVersionFloor: true },
          );
        }
      }

      // Check bin/pledgepack or bin/pledgepack.exe
      const localBinary = join(pledgepackDir, 'bin', 'pledgepack');
      if (existsSync(localBinary)) return localBinary;

      if (platform === 'win32') {
        const localExe = join(pledgepackDir, 'bin', 'pledgepack.exe');
        if (existsSync(localExe)) return localExe;
      }

      // Check platform-specific subdirectory (where postinstall downloads)
      const platformKey = `${platform}-${arch}`;
      const platformBinaryName = platform === 'win32' ? 'pledge.exe' : 'pledge';
      const platformBinary = join(pledgepackDir, 'bin', platformKey, platformBinaryName);
      if (existsSync(platformBinary)) return platformBinary;

      // Check root-level binary (some published packages include it at root)
      const rootBinaryName = platform === 'win32' ? 'pledge.exe' : 'pledge';
      const rootBinary = join(pledgepackDir, rootBinaryName);
      if (existsSync(rootBinary)) return rootBinary;

      // A source checkout linked as the dependency (`link:../pledgepack`):
      // the binary `cargo build` produced, release before debug.
      for (const profile of ['release', 'debug']) {
        const cargoBinary = join(pledgepackDir, 'target', profile, rootBinaryName);
        if (existsSync(cargoBinary)) return cargoBinary;
      }
    } catch (err) {
      // Version-floor violations must propagate — only genuine resolution
      // misses fall through to the next candidate path.
      if ((err as { pledgeVersionFloor?: boolean }).pledgeVersionFloor) throw err;
    }
  }

  return null;
}

/**
 * Runs the pledgepack binary with the given arguments. `opts.env` merges
 * over the parent environment (used for the PLEDGE_SECURITY_PRESET
 * passthrough — the binary's own env vars like PLEDGE_DIST_SIGN_KEY flow
 * through inheritance either way).
 */
export function runPledgepack(
  args: string[] = [],
  opts?: { env?: Record<string, string>; cwd?: string },
): Promise<void> {
  const binary = resolveBinary();
  if (!binary) {
    throw new Error(
      'pledgepack binary not found. The native binary may not have been downloaded. ' +
        'Try running "pnpm rebuild pledgepack" or install the platform-specific package.',
    );
  }

  const child = spawn(binary, args, {
    stdio: 'inherit',
    cwd: opts?.cwd ?? process.cwd(),
    env: { ...process.env, ...opts?.env },
  });

  return new Promise((resolve, reject) => {
    child.on('close', (code, signal) => {
      if (code === 0) resolve(undefined);
      else if (signal) reject(new Error(`pledgepack was stopped by ${signal}${SIGNAL_HINT[signal] ?? ''}`));
      else if (code === DIAGNOSTICS_EXIT_CODE) {
        // CONTRACT §4: exit 3 = policy violations, listed in the diagnostics file.
        const diagnostics = readDiagnostics(opts?.cwd ?? process.cwd()) ?? { schema_version: 1 as const, diagnostics: [] };
        reject(new PledgepackDiagnosticsError(diagnostics));
      } else reject(new Error(`pledgepack exited with code ${code}`));
    });
    child.on('error', reject);
  });
}

/** What usually is behind a signal that ends the bundler. */
const SIGNAL_HINT: Partial<Record<NodeJS.Signals, string>> = {
  SIGILL: ': this binary uses instructions the processor does not have. Use the one of the npm package, or build pledgepack on this machine.',
  SIGKILL: ': the system probably ran out of memory.',
};

/** First pledgepack version that speaks CONTRACT-V3 (policy v2 → manifest v3). */
export const CONTRACT_V3_PLEDGEPACK_VERSION = '0.5.0';

const versionCache = new Map<string, string | null>();

/**
 * The version of a binary that pledgepack's postinstall put in its package
 * (`bin/<platform>/pledge`): it downloads the release of that same version.
 */
function installedVersion(binary: string): string | null {
  const platformDir = dirname(binary);
  if (basename(platformDir) !== `${process.platform}-${process.arch}` || basename(dirname(platformDir)) !== 'bin') return null;
  try {
    const pkg = JSON.parse(readFileSync(join(platformDir, '..', '..', 'package.json'), 'utf-8')) as { name?: string; version?: string };
    return pkg.name === 'pledgepack' ? /^\d+\.\d+\.\d+/.exec(pkg.version ?? '')?.[0] ?? null : null;
  } catch {
    return null;
  }
}

/**
 * Version of the resolved binary (`0.5.0`), or null when unknown. Read from
 * its package, else asked with `--version`, which starts it once more.
 */
export function pledgepackBinaryVersion(binary: string | null = resolveBinary()): string | null {
  if (!binary) return null;
  if (versionCache.has(binary)) return versionCache.get(binary)!;
  let v = installedVersion(binary);
  try {
    const r = v === null ? spawnSync(binary, ['--version'], { encoding: 'utf-8', timeout: 10_000, windowsHide: true }) : null;
    if (r) v = /(\d+\.\d+\.\d+)/.exec(`${r.stdout ?? ''} ${r.stderr ?? ''}`)?.[1] ?? null;
  } catch {
    v = null;
  }
  versionCache.set(binary, v);
  return v;
}

/**
 * Whether the binary speaks CONTRACT-V3. An unknown version (no
 * `--version` output) is assumed to: the npm floor already enforces 0.5.0.
 */
export function usesContractV3(binary: string | null = resolveBinary()): boolean {
  const v = pledgepackBinaryVersion(binary);
  return v === null || !versionBelow(v, CONTRACT_V3_PLEDGEPACK_VERSION);
}
