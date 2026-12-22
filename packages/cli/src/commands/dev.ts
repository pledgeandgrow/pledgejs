import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import { resolveBundlerAdapter } from '../bundler-resolver';
import { startNodeServer, loadEnv, loadOrCreateDevCertificate } from 'pledgestack-server';
import { createDevStyles } from '../styles';
import { assertEnv } from 'pledgestack-shared';

const DEFAULT_BUNDLER_PORT = 3001;

/**
 * SECURITY-100 G-70: the warning printed when the dev server binds off
 * loopback, or null for loopback hosts.
 */
export function devBindWarning(hostname: string): string | null {
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname.endsWith('.localhost');
  if (loopback) return null;
  return (
    `\n  ⚠ Dev server binding to ${hostname} — exposed to the network.\n` +
    '    HMR, source maps, and the transform endpoint will be reachable by\n' +
    '    anyone who can route to this interface. Use localhost unless you\n' +
    '    intend to share the dev server.\n'
  );
}

/** Last day `bundler: 'vite'` is supported for `pledge dev` (ROADMAP goal 29). */
export const VITE_DEV_END_DATE = '2027-06-30';

let viteWarningPrinted = false;

/**
 * The one-time deprecation notice for `bundler: 'vite'` in `pledge dev`, or
 * null for any other bundler / after it has been printed once per process.
 */
export function viteDevWarning(bundler: string | undefined): string | null {
  if (bundler !== 'vite' || viteWarningPrinted) return null;
  viteWarningPrinted = true;
  return (
    `\n  ⚠ bundler: 'vite' is a dev-only fallback, supported until ${VITE_DEV_END_DATE}.\n` +
    '    `pledge build` refuses it; PledgePack is the supported bundler. Run\n' +
    '    `pledge codemod retire-vite .` to switch (see docs/guides/retire-vite.md).\n'
  );
}

/** Test helper: re-arm the once-per-process vite warning. */
export function resetViteDevWarningForTests(): void {
  viteWarningPrinted = false;
}

/**
 * Starts the development server.
 *
 * The configured bundler's dev server handles:
 *   - Module transformation (TSX→JS)
 *   - HMR via WebSocket with error overlay
 *   - CSS HMR
 *   - Import maps for bare specifiers
 *   - CJS→ESM interop for node_modules
 *   - File watching and incremental rebuilds
 *
 * PledgeStack's Node.js server handles:
 *   - SSR (React renderToString)
 *   - API routes
 *   - Middleware execution
 *   - Server actions
 *
 * Module/asset/HMR requests are proxied to the bundler's dev server.
 */
export async function devCommand(options: { port?: number; hostname?: string; https?: boolean } = {}): Promise<void> {
  const { loadConfig } = await import('../config-loader');
  let config: PledgeConfig;
  try {
    config = await loadConfig();
  } catch (err) {
    console.error('\n  ✖ Failed to load configuration:\n');
    console.error(`    ${err}\n`);
    process.exit(1);
  }

  // Dev-only surfaces (e.g. the kit dev inbox) are enabled by an explicit
  // NODE_ENV=development rather than by "anything but production".
  process.env.NODE_ENV ??= 'development';
  loadEnv(config.rootDir, 'development');

  // Validate required env vars before starting dev — fail fast with a clear
  // error instead of crashing on the first request that needs a missing var (#49).
  if (config.envSchema) {
    try {
      assertEnv(config.envSchema);
    } catch (err) {
      console.error('\n  ✖ Environment validation failed:\n');
      console.error(`    ${err}\n`);
      process.exit(1);
    }
  }

  const port = options.port ?? 3000;
  const hostname = options.hostname ?? 'localhost';

  // SECURITY-100 G-70: a dev server bound off loopback exposes HMR, source
  // maps, and the transform endpoint to the LAN. Warn loudly rather than
  // silently serving on 0.0.0.0 / a NIC address.
  const bindWarning = devBindWarning(hostname);
  if (bindWarning) console.warn(bindWarning);
  const bundlerPort = config.pledgepack?.devServer?.port ?? DEFAULT_BUNDLER_PORT;

  // ROADMAP-2 goal 121: `pledge dev --https` — a self-signed certificate
  // made with node:crypto (cached in .pledge/dev-https/, nothing installed
  // in any trust store), so Secure / __Host- cookies work as in production.
  let tls: { key: string; cert: string } | undefined;
  if (options.https) {
    const devCert = loadOrCreateDevCertificate(config.rootDir, hostname);
    tls = { key: devCert.key, cert: devCert.cert };
    console.log(`  → https: ${devCert.created ? 'generated a' : 'reusing the'} self-signed certificate for ${devCert.hosts.join(', ')} (.pledge/dev-https/, valid until ${devCert.notAfter.toISOString().slice(0, 10)}).`);
    console.log('    Your browser will warn once: the certificate is not in any trust store.');
  }

  console.log('\n  PledgeStack — Starting dev server...\n');

  // Before the bundler starts: it reads the compiled stylesheets.
  const devStyles = createDevStyles(config);
  await devStyles();

  // Start the configured bundler's dev server
  const bundlerName = config.bundler ?? 'pledgepack';
  const viteWarning = viteDevWarning(bundlerName);
  if (viteWarning) console.warn(viteWarning);
  console.log(`  → Starting ${bundlerName} dev server...`);

  // A dev route table from an earlier pledgepack session must not steer
  // another bundler's pages (the pledgepack adapter rewrites it on start).
  rmSync(join(config.rootDir, '.pledge', 'dev-route-assets.json'), { force: true });
  // Server errors in dev point at the source line (transforms carry inline
  // source maps), for the overlay's code frame (ROADMAP-2 goal 118).
  process.setSourceMapsEnabled?.(true);

  // Typed routes stay current as pages are added or renamed (ROADMAP-2 goal 120).
  try {
    const { watchRouteTypes } = await import('pledgestack-core');
    watchRouteTypes(config, { onError: (err) => console.warn(`  ⚠ Route types not updated: ${(err as Error).message ?? err}`) });
  } catch {
    /* an older pledgestack-core without the watcher */
  }

  // Egress learning mode: record the hosts the app reaches that egress.allow
  // does not cover yet (`pledge egress` proposes them for review).
  if (config.unsafe?.egress !== false) {
    const { installEgressLearning, egressDecision } = await import('pledgestack-server');
    const allow = egressDecision({ capabilities: [], egress: config.egress, unsafe: config.unsafe, selfHosts: [`localhost:${port}`, `127.0.0.1:${port}`] }).allow;
    installEgressLearning({ rootDir: config.rootDir, allow, log: (line) => console.log(line) });
  }

  const adapter = await resolveBundlerAdapter(bundlerName);
  const devServerStart = adapter.startDevServer(config, {
    port,
    bundlerPort,
    hostname,
  });

  // ROADMAP-2 goal 117: pledgepack serves on the port it is given, so the
  // Node SSR server starts while it boots; requests wait for it
  // (`bundlerReady`). Other bundlers may pick their own port: start after.
  if (bundlerName === 'pledgepack') {
    startNodeServer({
      config,
      port,
      hostname,
      isDev: true,
      devStyles,
      pledgepackPort: bundlerPort,
      adapter,
      bundlerReady: devServerStart,
      https: tls,
    });
  }
  const devServer = await devServerStart;

  // The bundler port is internal (module transforms/HMR only) — opening it in
  // a browser shows a bare client-only shell, so don't present it as a URL.
  console.log(`  → ${bundlerName} ready (internal port ${devServer.port})`);

  if (bundlerName !== 'pledgepack') {
    // Start PledgeStack's Node.js SSR server
    startNodeServer({
      config,
      port,
      hostname,
      isDev: true,
      devStyles,
      pledgepackPort: devServer.port,
      adapter,
      https: tls,
    });
  }
}

export type { PledgeConfig };
