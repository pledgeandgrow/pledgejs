/**
 * The server part of an app inside a Vercel Function. `pledge deploy --target
 * vercel` (and `pledge build` on Vercel) puts this file, the build output and
 * the app's packages into the function; Vercel calls `handler(req, res)`.
 *
 * It is the server of `pledge start`, without a port of its own: the same
 * headers, checks and limits. Node's file sandbox is not used, because Vercel
 * starts the process; its file system is read-only.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { installRuntimeNetworkGuards, startNodeServer, startTracingFromEnv } from 'pledgestack-server';
import { assertEnv, type PledgeConfig } from 'pledgestack-shared';
import './renderers';
import { resolveBundlerAdapter } from './bundler-resolver';
import { loadConfig } from './config-loader';
import { readRuntimeSecurity } from './runtime-security';

/** The names Vercel gives this deployment. They come from its settings, not from a request. */
export function vercelHosts(env: Record<string, string | undefined>): string[] {
  return [env.VERCEL_PROJECT_PRODUCTION_URL, env.VERCEL_BRANCH_URL, env.VERCEL_URL].filter((h): h is string => typeof h === 'string' && /^[a-z0-9.-]+$/i.test(h)).map((h) => h.toLowerCase());
}

/** The app's config, for a server that only Vercel's proxy can reach. */
export function vercelConfig(config: PledgeConfig, env: Record<string, string | undefined>): PledgeConfig {
  const hosts = vercelHosts(env);
  const main = env.VERCEL_ENV === 'production' ? hosts[0] : hosts[hosts.length - 1];
  return {
    ...config,
    // A preview must not answer as the production site.
    siteUrl: env.VERCEL_ENV === 'production' || !main ? config.siteUrl ?? (main && `https://${main}`) : `https://${main}`,
    allowedHosts: [...new Set([...(config.allowedHosts ?? []), ...hosts])],
    // Vercel overwrites the forwarding headers a visitor sends; see PEER.
    trustedProxies: [PEER],
  };
}

/** Every request comes from Vercel's proxy in the same machine. */
const PEER = '127.0.0.1';

export async function createVercelHandler(rootDir: string): Promise<(req: IncomingMessage, res: ServerResponse) => void> {
  process.env.NODE_ENV = 'production';
  // The function's files are read-only, except /tmp.
  process.env.JITI_FS_CACHE ??= 'false';
  process.env.PLEDGE_MAINTENANCE_FILE ??= join('/tmp', 'pledge-maintenance.json');
  const config = vercelConfig(await loadConfig(rootDir), process.env);
  if (config.envSchema) assertEnv(config.envSchema);
  const { security, errors } = await readRuntimeSecurity(config);
  if (errors.length) throw new Error(`The build manifest is not valid:\n${errors.join('\n')}`);
  startTracingFromEnv();
  installRuntimeNetworkGuards({
    capabilities: security?.capabilities ?? [],
    egress: config.egress,
    ssrf: config.ssrf,
    unsafe: config.unsafe,
    selfHosts: [],
    routes: security?.routes ?? [],
    rootDir: config.rootDir,
    onDeny: (host) => console.warn(`[pledgestack] egress blocked: ${host} (not a declared net:<host> capability)`),
  });
  const server = startNodeServer({
    config,
    hostname: 'localhost',
    isDev: false,
    adapter: await resolveBundlerAdapter(config.bundler ?? 'pledgepack'),
    runtimeCsp: security?.csp ?? {},
    listen: false,
    // Each of the deployment's names is an origin of its own.
    origins: Object.fromEntries(vercelHosts(process.env).map((host) => [host, `https://${host}`])),
  });
  return (req, res) => {
    Object.defineProperty(req.socket, 'remoteAddress', { value: PEER, configurable: true });
    server.emit('request', req, res);
  };
}
