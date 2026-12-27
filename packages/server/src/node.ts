import { createServer, type IncomingMessage, type ServerResponse, type Server, request as httpRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { join, extname } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { canonicalPath, timingSafeEqualStr, inlineScriptHashes, isPlaceholderSecurityTxt, trySafePath } from 'pledgestack-shared';
import type { PledgeConfig, BundlerAdapter, SafePath } from 'pledgestack-shared';
import { createRequestHandler } from './handler';
import { showErrorDetails } from './error-details';
import { tryServePledgeVirtual, tryServeRouterModule } from './virtual-modules';
import { loadInstrumentation } from './instrumentation';
import { addVary, compressBuffer, compressStream, isCompressibleType, MIN_COMPRESS_BYTES, negotiateEncoding, peekWholeBody } from './http-encoding';
import { createOverloadGate } from './overload';
import { createReadinessProbe } from './readiness';
import { sendPublicFile } from './public-file';
import { applySecurityHeaders } from './security-headers';
import { applyLoggingPrivacy } from './observability';
import { staticAssetHeaders, getMimeType } from './mime-types';
import { isETagMatch } from './etag';
import { notModifiedSince } from './http-range';
import { createHealthCheck } from './health';
import { createMetricsCollector, createMetricsMiddleware } from './metrics';
import { createCountryGate } from './country-gate';
import { createHostCheck, createHostLog, WRONG_HOST } from './dns-rebinding';
import { isRemoteTrusted } from './trusted-proxy';
import { requestOrigin, requestUrl, trustedOrigins } from './request-origin';
import { setupGracefulShutdown } from './graceful-shutdown';
import { createMaintenanceGate, isMaintenanceExempt, maintenanceResponse } from './maintenance';
import { createWsUpgradeHandler, type WsRouteHandler, type WsUpgradeOptions } from './ws-upgrade';
import { createHMRWatcher, type HMRWatcher } from './hmr';
import { createHmrFrameFilter } from './hmr-filter';
import { devServerOnlySource, isProjectFile } from './dev-client-graph';
import { prewarmDevSsr } from './dev-prewarm';
import type { RuntimeCsp } from './runtime-security';
import { mayCompress } from './compression-policy';
import { isOnionOnly, listenOnion, onionPeer, restrictCspToOnion, stripOnionHeaders } from './onion';
import { maxBodySize } from './env-limits';
import { publicCacheControl } from './static-cache';
import { pipeWebStreamToResponse } from './stream-pipe';

export interface NodeServerOptions {
  /** Dev only: brings the compiled stylesheets up to date before one is served. */
  devStyles?: () => Promise<void>;
  config: PledgeConfig;
  port?: number;
  hostname?: string;
  isDev?: boolean;
  /** Bundler dev server port for proxying module/asset/HMR requests */
  pledgepackPort?: number;
  /** Where the bundler's dev server listens (default: `hostname`). */
  pledgepackHostname?: string;
  /** Optional bundler adapter — if provided, used for module transforms instead of legacy transformFile */
  adapter?: BundlerAdapter;
  /**
   * App WebSocket routes keyed by exact pathname (e.g. `/ws/chat`), served on
   * upgrade using the optional `ws` peer dependency. Handlers are
   * `pledgestack-ws` WebSocketRoute objects (createAuthenticatedWSRoute works).
   */
  wsRoutes?: Record<string, WsRouteHandler>;
  /** Optional pre-upgrade auth; null/throw => 401 and the socket is destroyed. */
  wsAuthenticate?: WsUpgradeOptions['authenticate'];
  /** @internal test hook: override the lazy `ws` loader. */
  wsLoader?: WsUpgradeOptions['loadWs'];
  /**
   * CSP inputs from the PledgePack manifest v2 (CONTRACT §5–§6): manifest
   * script/style hashes and the Trusted Types policy names. `pledge start`
   * fills this from `__pledge_ps_manifest.json`.
   */
  runtimeCsp?: RuntimeCsp;
  /**
   * Dev only (ROADMAP-2 goal 117): resolves when the bundler's dev server is
   * up. `pledge dev` opens this server while pledgepack is still starting;
   * every request and HMR upgrade waits for it (a failed start answers 503).
   */
  bundlerReady?: Promise<unknown>;
  /**
   * Serve over TLS with this key and certificate (PEM) — `pledge dev --https`
   * (ROADMAP-2 goal 121). Requests then see an `https:` URL, so `Secure` and
   * `__Host-` cookies behave as in production.
   */
  https?: { key: string; cert: string };
  /**
   * ROADMAP-2 goal 182: run on SIGTERM/SIGINT after in-flight requests have
   * finished (e.g. `queue.shutdown()` so running jobs complete).
   */
  onShutdown?: Array<() => Promise<void> | void>;
  /** ms that `/ready` answers 503 before the listener closes (default 0; `PLEDGE_SHUTDOWN_DRAIN_MS`). */
  shutdownDrainMs?: number;
  /** `false`: no port is opened; the caller hands requests over with `server.emit('request', req, res)` (Vercel). */
  listen?: boolean;
  /** Further host names of this deployment and the origin each stands for. Set by the operator, never from a request. */
  origins?: Record<string, string>;
  /** @internal test hook: replaces `process.exit` at the end of a graceful shutdown. */
  shutdownExit?: (code: number) => void;
}

/**
 * Creates and starts a Node.js HTTP server for PledgeStack.
 *
 * In dev mode with pledgepackPort set:
 *   - Module/asset/HMR requests are proxied to PledgePack's Rust dev server
 *   - SSR, API routes, and middleware are handled by Node.js
 *   - HMR is handled by PledgePack's Rust server (WebSocket proxy)
 *
 * In production mode:
 *   - All requests handled by Node.js from pre-bundled output
 */

/**
 * Whether a public/ pathname contains a dotfile segment that must not be
 * served. Everything under /.well-known/ stays public (security.txt, ACME
 * challenges); any other `.` segment (.env, .git, .htaccess, .DS_Store) is
 * blocked — these files land in public/ by accident, not intent.
 */
export function isBlockedDotPath(pathname: string): boolean {
  // Backslash is a separator too: on Windows `/sub%5c.env` decodes to
  // `sub\.env`, which the file system reads as `sub/.env`.
  const segments = pathname.split(/[\\/]/).filter(Boolean);
  if (!segments.some((s) => s.startsWith('.'))) return false;
  return segments[0] !== '.well-known';
}

/**
 * Write an error response with baseline security headers. Raw adapter
 * writeHead paths bypass the handler's security pipeline, so error bodies
 * (which can echo request-derived text) must still carry nosniff/no-store.
 */
function writeError(
  res: ServerResponse,
  status: number,
  body: string,
  contentType = 'text/plain',
  extra: Record<string, string> = {},
): void {
  res.writeHead(status, {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(body);
}

/** How long a client that is still sending a refused body is listened to. */
const REFUSED_BODY_MS = 2000;

/**
 * 413 for a body over the limit. The whole answer goes out at once, and the
 * rest of the upload is read and thrown away for a moment before it is ended:
 * Node closes the connection when a `Connection: close` answer ends, and
 * closing with the upload still arriving resets it, so the client shows a
 * network error instead of the reason.
 */
function refuseBody(req: IncomingMessage, res: ServerResponse, limit: number): void {
  const body = `Request body too large: the limit is ${limit} bytes (PLEDGE_MAX_BODY_SIZE)`;
  res.writeHead(413, {
    'Content-Type': 'text/plain',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    Connection: 'close',
  });
  res.write(body);
  const finish = () => {
    clearTimeout(timer);
    res.end();
  };
  const timer = setTimeout(() => {
    finish();
    req.destroy();
  }, REFUSED_BODY_MS);
  timer.unref();
  req.on('error', () => {});
  req.once('end', finish);
  req.once('close', finish);
  req.resume();
}

const gracefulShutdowns = new WeakMap<Server, (signal: string) => Promise<void>>();

/**
 * Starts the same graceful shutdown a SIGTERM would, for one server only
 * (ROADMAP-2 goals 182, 186): readiness 503, drain delay, listener closed,
 * in-flight requests finished, `onShutdown` hooks, then the exit hook.
 * For embedding and for running several servers in one process.
 */
export function shutdownNodeServer(server: Server, reason = 'shutdownNodeServer'): Promise<void> {
  const fn = gracefulShutdowns.get(server);
  if (!fn) throw new Error('shutdownNodeServer: not a server started by startNodeServer');
  return fn(reason);
}

/** Answered under any host name in production: load balancers and collectors use addresses and internal names. */
const HOST_EXEMPT = new Set(['/health', '/ready', '/metrics']);

export function startNodeServer(options: NodeServerOptions) {
  const { config, port = 3000, hostname = 'localhost', isDev = false, pledgepackPort, pledgepackHostname = hostname, adapter, wsRoutes = {}, wsAuthenticate, wsLoader, runtimeCsp = {}, bundlerReady, https: tls, onShutdown = [], listen = true, origins = {} } = options;
  const scheme = tls ? 'https' : 'http';
  // Dev is opened at its own address, not at the site's.
  const siteOrigin = requestOrigin({ scheme, siteUrl: isDev && !isOnionOnly(config) ? undefined : config.siteUrl, bindHostname: hostname, port });
  // The caller reports a failed bundler start; here it only gates requests.
  bundlerReady?.catch(() => {});
  if (isDev && bundlerReady) {
    const jsxImportSource = config.render === 'html' ? 'pledgestack/html' : undefined;
    if (pledgepackPort && (!adapter || adapter.name === 'pledgepack')) {
      // pledgepack transforms SSR modules (goal 109): warm once it answers.
      const transformServer = { port: pledgepackPort, hostname: config.pledgepack?.devServer?.host };
      bundlerReady.then(() => prewarmDevSsr(config.rootDir, { alias: config.alias, jsxImportSource, transformServer }), () => {});
    } else {
      void prewarmDevSsr(config.rootDir, { alias: config.alias, jsxImportSource });
    }
  }
  // Dev adds pledgepack's HMR policy (CONTRACT §6).
  const trustedTypesPolicies = runtimeCsp.trustedTypesPolicies ?? (isDev ? ['pledge', 'pledge#hmr'] : ['pledge']);
  const { handler, invalidate, resolveWsRoute, checkWsUpgrade, routeLabel, answersPath } = createRequestHandler({ config, isDev, pledgepackPort, adapter });
  // ROADMAP goal 58: truncated (or omitted) client IPs in framework logs.
  applyLoggingPrivacy(config);

  // Dev-mode SSR invalidation: the handler's module loader caches transformed
  // modules per request context, but nothing cleared it on file change — edits
  // were invisible until server restart. The bundler's own watcher covers
  // client HMR; this covers the Node-side SSR module graph. Watches rootDir
  // (not just appDir) so routes importing lib/, components/, or config files
  // outside the app dir also invalidate; createHMRWatcher ignores
  // .pledge-cache writes so transform output doesn't retrigger invalidation.
  //
  // Goal 119: fast server rebuilds — editing a server entry (route.ts, page.tsx,
  // layout.tsx, …) invalidates only that module; editing a shared file
  // (lib/, components/, config) invalidates everything.
  const serverEntryRe = /(^|\/)(route|page|layout|loading|error|template|not-found)\.(ts|tsx|js|jsx|mjs|mts)$/;
  let devWatcher: HMRWatcher | null = null;
  if (isDev) {
    try {
      devWatcher = createHMRWatcher({
        watchDir: config.rootDir,
        onChange: (filePath) => {
          if (filePath && serverEntryRe.test(filePath)) {
            invalidate(filePath);
          } else {
            invalidate();
          }
        },
      });
      devWatcher.start();
    } catch {
      // Recursive fs.watch unavailable (unsupported platform/fs) — dev SSR
      // serves stale modules until restart; client HMR still works.
      devWatcher = null;
    }
  }

  let startup: 'running' | 'done' | 'failed' = 'running';
  const proxyTarget = pledgepackPort ? `http://${pledgepackHostname}:${pledgepackPort}` : null;

  // Set up health check endpoint
  // Memory and uptime help an attacker time and size attacks: dev only.
  const healthCheck = createHealthCheck({ path: '/health', includeMemory: isDev, includeUptime: isDev });

  // Set up metrics collection
  const metricsCollector = createMetricsCollector();
  const metricsMiddleware = createMetricsMiddleware(metricsCollector);
  const overload = createOverloadGate();
  const failedReadinessChecks = createReadinessProbe();

  // Set up graceful shutdown with request tracking
  const shutdownServers: Server[] = [];
  const shutdown = setupGracefulShutdown({
    servers: shutdownServers,
    onShutdown,
    drainDelayMs: options.shutdownDrainMs ?? (parseInt(process.env.PLEDGE_SHUTDOWN_DRAIN_MS ?? '0', 10) || 0),
    ...(options.shutdownExit ? { exit: options.shutdownExit } : {}),
    // `pledge start --reload` workers: other workers keep serving, so a
    // retiring one waits out idle keep-alive connections instead of resetting them.
    keepIdleConnections: process.env.PLEDGE_RELOAD_WORKER === '1',
  });
  if (process.env.PLEDGE_RELOAD_WORKER === '1' && process.send) {
    // The reload supervisor retires this worker with a drain message
    // (cluster's disconnect() would close idle keep-alive sockets at once).
    process.on('message', (msg: unknown) => {
      if ((msg as { type?: unknown } | null)?.type !== 'pledge:drain') return;
      process.send?.({ type: 'pledge:draining' });
      void shutdown.shutdown('reload');
    });
  }

  // ROADMAP-2 goal 190: `pledge maintenance on` answers 503 everywhere but the probes.
  const maintenance = createMaintenanceGate(config.rootDir);

  const hostCheck = createHostCheck(config, { isDev, bindHostname: hostname });
  const onionHostCheck = createHostCheck(config, { isDev, onionAddress: config.onion?.address });
  const logRefusedHost = createHostLog();
  const answersTo = (host: string | undefined, viaOnion: boolean): boolean => {
    const ok = (viaOnion ? onionHostCheck : hostCheck)(host);
    if (!ok) logRefusedHost(host);
    return ok;
  };

  // Who may come in by country. Through Tor nobody's proxy named one.
  const countryGate = createCountryGate(config);
  const countryRefusal = (req: IncomingMessage, viaOnion: boolean) => isDev ? null : countryGate(
    (name) => String(req.headers[name] ?? ''),
    !viaOnion && isRemoteTrusted(req.socket.remoteAddress, config.trustedProxies),
  );

  const originOf = (host: string | undefined, own: string): string => (host !== undefined && Object.hasOwn(origins, host.toLowerCase()) ? origins[host.toLowerCase()] : own);

  // `viaOnion`: the request came through Tor (onion.ts): onion origin, per-circuit limits, fewer headers.
  const makeListener = (origin: string, viaOnion: boolean) => async (req: IncomingMessage, res: ServerResponse) => {
    // Track in-flight request for graceful shutdown
    shutdown.trackRequest(req, res);
    // No Date header on the onion service: the server's clock skew can link it to its clearnet host.
    if (viaOnion) res.sendDate = false;

    if (bundlerReady) {
      try {
        await bundlerReady;
      } catch {
        writeError(res, 503, 'The bundler dev server failed to start');
        return;
      }
    }

    try {
      // The origin comes from config.siteUrl or the bind address, or is the
      // one the operator listed for this name (`origins`). It is never made
      // from the request's Host (SECURITY-100 #35); see request-origin.ts. The
      // onion listener has its own configured origin, chosen by listener.
      const url = requestUrl(req.url, viaOnion ? origin : originOf(req.headers['host'], origin));

      // Only this app's own names get an answer (DNS rebinding). Probes and the
      // token-guarded metrics are asked for under any name.
      if (!answersTo(req.headers['host'], viaOnion) && (isDev || !HOST_EXEMPT.has(canonicalPath(url.pathname)))) {
        writeError(res, 421, isDev ? `${WRONG_HOST} Add it to allowedHosts in pledge.config.ts.` : WRONG_HOST);
        return;
      }

      const refused = HOST_EXEMPT.has(canonicalPath(url.pathname)) ? null : countryRefusal(req, viaOnion);
      if (refused) {
        res.writeHead(refused.status, refused.headers);
        res.end(req.method === 'HEAD' ? undefined : refused.body);
        return;
      }

      // The build's attestation and public file hashes, for checking the
      // live site from outside (`pledge report verify --url`); opt-in.
      if (config.publishAttestation && !isDev && (url.pathname === '/.well-known/pledge-attestation.json' || url.pathname === '/.well-known/pledge-public-files.json')) {
        const name = url.pathname.endsWith('attestation.json') ? 'attestation.json' : 'public-files.json';
        const body = await readFile(join(config.rootDir, config.outDir, '__pledge__', name)).catch(() => null);
        if (body) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' });
          res.end(req.method === 'HEAD' ? undefined : body);
          return;
        }
      }

      const path = canonicalPath(url.pathname);
      // Liveness: the process is up (ROADMAP-2 goal 182).
      if (path === '/health') {
        const result = await healthCheck.handler();
        res.writeHead(result.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(result.body);
        return;
      }

      // Readiness: 503 once shutdown has started, so load balancers stop
      // sending new traffic while in-flight requests finish.
      if (path === '/ready') {
        const failed = shutdown.isShuttingDown() ? [] : await failedReadinessChecks();
        // Until `register()` is through, what it prepares is not there.
        if (!isDev && startup !== 'done') failed.push('instrumentation');
        const status = shutdown.isShuttingDown() ? 'shutting-down' : failed.length ? 'not-ready' : 'ready';
        res.writeHead(status === 'ready' ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ status, ...(failed.length ? { failed } : {}) }));
        return;
      }

      if (!isDev && !isMaintenanceExempt(url.pathname)) {
        const state = maintenance.check();
        if (state) {
          const page = maintenanceResponse(state);
          res.writeHead(page.status, page.headers);
          res.end(req.method === 'HEAD' ? undefined : page.body);
          return;
        }
      }

      // Metrics endpoint — require authentication via bearer token to prevent
      // information disclosure of route structure and traffic patterns.
      if (path === '/metrics') {
        const metricsToken = process.env.PLEDGE_METRICS_TOKEN;
        // In production the endpoint exists only with a token: open, it showed
        // traffic and route structure to anyone.
        if (!metricsToken && !isDev) {
          writeError(res, 404, 'Not Found');
          return;
        }
        if (metricsToken) {
          const auth = req.headers['authorization'];
          if (typeof auth !== 'string' || !timingSafeEqualStr(auth, `Bearer ${metricsToken}`)) {
            writeError(res, 401, 'Unauthorized');
            return;
          }
        }
        metricsCollector.gauge('http.requests_in_flight', overload.active);
        metricsCollector.gauge('http.requests_limit', overload.limit);
        metricsCollector.gauge('http.requests_refused', overload.refused);
        const { rss, heapUsed } = process.memoryUsage();
        metricsCollector.gauge('process.resident_memory_bytes', rss);
        metricsCollector.gauge('process.heap_used_bytes', heapUsed);
        metricsCollector.gauge('process.uptime_seconds', Math.round(process.uptime()));
        // Prometheus reads the text format; `Accept: application/json` gets the same numbers as JSON.
        const json = /\bapplication\/json\b/.test(String(req.headers['accept'] ?? ''));
        res.writeHead(200, {
          'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; version=0.0.4; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(json ? JSON.stringify(metricsCollector.json(), null, 2) : metricsCollector.export());
        return;
      }

      // ROADMAP-2 goal 122: the dev overlay's Security panel reads this (dev only).
      if (isDev && url.pathname === '/__pledge__/security-panel.json') {
        let body: unknown;
        try {
          body = adapter?.securityPanel ? await adapter.securityPanel(config) : { source: 'none', mode: 'unknown', routes: [], unavailable: 'this bundler has no security panel' };
        } catch (err) {
          body = { source: 'none', mode: 'unknown', routes: [], unavailable: String((err as Error)?.message ?? err) };
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(JSON.stringify(body));
        return;
      }

      // Styles follow the classes in the source: compile before serving them.
      if (isDev && options.devStyles && url.pathname.endsWith('.css')) await options.devStyles();

      if (await tryServePledgeVirtual(req, res, config, isDev, pledgepackPort)) return;

      // Dev only: the module imports every route file, so in production it
      // handed scanners the full page and API map with source paths.
      if (isDev && tryServeRouterModule(req, res, config)) return;

      const toBundler = proxyTarget !== null && shouldProxyToBundler(url.pathname);
      const serverOnly = toBundler ? devServerOnlySource(config, url.pathname) : null;
      // An address that only looks like a file (`/files/x.png`) may be a route.
      // Files of the project come first, so `app/[...slug]` does not swallow them.
      const isRoute = toBundler && !serverOnly && !isBundlerPath(url.pathname) && !isProjectFile(config, url.pathname) && await answersPath(url.pathname);
      if (proxyTarget && toBundler && !isRoute) {
        if (serverOnly) {
          writeError(res, 403, `${serverOnly} only runs on the server: no client entry imports it, so the dev server does not send its source to the browser.`);
          return;
        }
        // app/favicon.ico and public/ files are pledgejs's to serve.
        if (/\.ico$/i.test(url.pathname) && await tryServeStatic(req, res, config, isDev)) return;
        proxyRequest(req, res, proxyTarget);
        return;
      }

      if (await tryServeStatic(req, res, config, isDev)) return;

      // Read the request body for any method that can carry one, preserving
      // raw bytes as a Buffer so binary/multipart uploads aren't corrupted by
      // UTF-8 decoding (the handler accepts string | Buffer). GET/HEAD never
      // have a body. (Previously only POST/PUT/PATCH were read, and always
      // UTF-8-stringified, dropping DELETE bodies and mangling uploads.)
      // Enforce a max body size to prevent memory exhaustion from oversized
      // POSTs (default 1MB, configurable via PLEDGE_MAX_BODY_SIZE in bytes).
      const MAX_BODY_SIZE = maxBodySize();
      let body: Buffer | null = null;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const chunks: Buffer[] = [];
        let totalSize = 0;
        // A declared length over the limit is refused before a byte is read.
        if (Number(req.headers['content-length'] ?? 0) > MAX_BODY_SIZE) {
          refuseBody(req, res, MAX_BODY_SIZE);
          return;
        }
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          totalSize += (chunk as Buffer).length;
          if (totalSize > MAX_BODY_SIZE) {
            refuseBody(req, res, MAX_BODY_SIZE);
            return;
          }
          chunks.push(chunk as Buffer);
        }
        body = chunks.length > 0 ? Buffer.concat(chunks) : null;
      }

      // Labelled by route pattern: raw paths put reset or magic-link tokens
      // in the metrics and grew a label per scanner probe.
      const slot = overload.enter();
      if (!slot) {
        writeError(res, 503, 'The server is busy. Please try again in a moment.', 'text/plain', { 'Retry-After': '2' });
        return;
      }
      // The visitor left: `request().signal` and a route handler's
      // `req.signal` say so, and their work can stop.
      const gone = new AbortController();
      const onGone = () => { if (!res.writableFinished) gone.abort(new DOMException('The client disconnected', 'AbortError')); };
      res.once('close', onGone);
      const remoteAddress = viaOnion ? onionPeer(req.socket) : req.socket.remoteAddress;
      let response: Awaited<ReturnType<typeof handler>>;
      try {
        const metricsRoute = await routeLabel(url.pathname);
        const metricsStartTime = metricsMiddleware.requestStart(req.method ?? 'GET', metricsRoute);
        response = await handler({ url, method: req.method ?? 'GET', headers: req.headers as Record<string, string>, body, remoteAddress, signal: gone.signal });
        metricsMiddleware.requestEnd(req.method ?? 'GET', metricsRoute, response.status, metricsStartTime);
      } finally {
        slot.release();
      }
      if (res.destroyed) {
        if (response.body instanceof ReadableStream) response.body.cancel().catch(() => {});
        return;
      }

      // Auto-apply security headers to all responses. x-forwarded-proto is
      // honored only from a trusted peer — otherwise any client could claim
      // HTTPS and (worse) influence Secure-cookie decisions downstream.
      const remoteTrusted = isRemoteTrusted(remoteAddress, config.trustedProxies);
      const isHttps = (req.socket as { encrypted?: boolean }).encrypted === true
        || (remoteTrusted && req.headers['x-forwarded-proto'] === 'https');
      // In dev, the bundler dev server serves module/HMR assets from its own
      // origin — allow it in CSP so strict script-src doesn't break HMR.
      const cspExtras = isDev && pledgepackPort
        ? {
            // React and react-refresh come from esm.sh in dev (the dev import
            // map); hash-only CSPs (error pages, no nonce) need the host.
            scriptSrc: [`http://${pledgepackHostname}:${pledgepackPort}`, `http://localhost:${pledgepackPort}`, 'https://esm.sh'],
            connectSrc: [
              `http://${pledgepackHostname}:${pledgepackPort}`, `http://localhost:${pledgepackPort}`,
              `ws://${pledgepackHostname}:${pledgepackPort}`, `ws://localhost:${pledgepackPort}`,
            ],
            allowEval: true,
          }
        : { allowEval: isDev };
      // ISR/prerendered responses carry no per-request nonce — derive CSP
      // 'sha256-…' hash sources from the frozen inline scripts instead of
      // falling back to 'unsafe-inline' (see security-headers.ts).
      const contentType = response.headers?.['Content-Type']
        ?? response.headers?.['content-type'];
      const scriptHashes = !response.cspNonce
        && typeof response.body === 'string'
        && typeof contentType === 'string'
        && contentType.includes('text/html')
          ? await inlineScriptHashes(response.body)
          : undefined;
      const headers: Record<string, string | string[]> = applySecurityHeaders(
        { ...response.headers },
        config,
        isHttps,
        {
          cspNonce: response.cspNonce,
          scriptHashes,
          manifestScriptHashes: runtimeCsp.scriptHashes,
          styleHashes: runtimeCsp.styleHashes,
          trustedTypesPolicies,
          reportOnly: config.cspReportOnly === true,
          reportUri: '/__pledge__/csp-report',
          requestPath: url.pathname + url.search,
          ...cspExtras,
        },
      );
      // Dev servers are discoverable — keep them out of search indexes even
      // if the port leaks to the public internet.
      if (isDev) headers['X-Robots-Tag'] = 'noindex, nofollow';
      // `pledge dev --https`: no HSTS from a dev server — it would pin
      // localhost to https in the browser for a year (goal 121).
      if (isDev && tls && !Object.keys(response.headers ?? {}).some((k) => k.toLowerCase() === 'strict-transport-security')) {
        delete headers['Strict-Transport-Security'];
      }
      // Emit each Set-Cookie as its own header (Node's writeHead accepts an
      // array value for a header field).
      if (response.cookies && response.cookies.length > 0) {
        headers['Set-Cookie'] = response.cookies;
      }
      let responseBody: string | Buffer | null = null;
      let streamBody = response.body !== null && typeof response.body === 'object' ? response.body : null;

      // Compression. BREACH: see compression-policy.ts. config.compression ===
      // false is the global opt-out; an answer that is already encoded, or a
      // part of a file, is left alone.
      const header = (name: string) => String(headers[Object.keys(headers).find((k) => k.toLowerCase() === name) ?? ''] ?? '');
      const mayEncode = response.status !== 204 && response.status !== 206 && response.status !== 304
        && config.compression !== false && !response.isBase64
        && isCompressibleType(header('content-type')) && !header('content-encoding') && !/\bno-transform\b/i.test(header('cache-control'))
        && mayCompress(req.headers, response.cookies);
      const encoding = mayEncode ? negotiateEncoding(req.headers['accept-encoding'] as string | undefined) : null;
      const encoded = () => {
        headers['Content-Encoding'] = encoding!;
        for (const name of Object.keys(headers)) {
          if (/^content-length$/i.test(name)) delete headers[name];
          // The bytes differ from the plain ones now: a strong ETag would lie.
          else if (/^etag$/i.test(name) && !String(headers[name]).startsWith('W/')) headers[name] = `W/${String(headers[name])}`;
        }
      };
      const compressWhole = async (whole: Buffer): Promise<Buffer> => {
        if (!mayEncode || whole.length < MIN_COMPRESS_BYTES) return whole;
        addVary(headers, 'Accept-Encoding');
        if (!encoding) return whole;
        const out = await compressBuffer(whole, encoding);
        encoded();
        return out;
      };

      if (streamBody && mayEncode && req.method !== 'HEAD') {
        const peeked = await peekWholeBody(streamBody);
        if ('whole' in peeked) {
          streamBody = null;
          responseBody = await compressWhole(peeked.whole);
        } else {
          streamBody = peeked.stream;
          addVary(headers, 'Accept-Encoding');
          if (encoding) {
            encoded();
            streamBody = compressStream(streamBody, encoding);
          }
        }
      }

      if (typeof response.body === 'string') {
        if (response.isBase64) {
          // Binary content carried as base64 — decode to bytes and send as-is
          // (no text compression). This branch was previously unreachable, so
          // every binary response (OG images, downloads) sent an empty body.
          responseBody = Buffer.from(response.body, 'base64');
        } else {
          responseBody = mayEncode && response.body.length >= MIN_COMPRESS_BYTES / 4 ? await compressWhole(Buffer.from(response.body, 'utf-8')) : response.body;
        }
      }

      if (viaOnion) {
        stripOnionHeaders(headers);
        if (config.onion?.noClearnet !== false) restrictCspToOnion(headers);
      }
      // With its length, a body leaves in one write with the headers.
      if (responseBody !== null && response.status !== 204 && response.status !== 304) {
        for (const name of Object.keys(headers)) if (/^(?:content-length|transfer-encoding)$/i.test(name)) delete headers[name];
        headers['Content-Length'] = String(Buffer.byteLength(responseBody));
      }
      const streams = req.method !== 'HEAD' && responseBody === null && streamBody !== null;
      if (!streams) res.writeHead(response.status, headers);
      if (req.method === 'HEAD') {
        // HEAD must return headers only — Content-Length still reflects the
        // would-be body, but nothing is written to the socket. A streamed
        // body is cancelled so its render stops instead of running unread.
        if (response.body instanceof ReadableStream) {
          response.body.cancel().catch(() => {});
        }
        res.end();
      } else if (responseBody !== null) {
        res.end(responseBody);
      } else if (streamBody) {
        // ReadableStream body — pipe it through with backpressure handling.
        // A client that disconnects while we wait for `drain` ends the wait
        // and cancels the source (bug 14: it used to hang forever).
        try {
          await pipeWebStreamToResponse(streamBody, res, (length) => {
            if (length !== undefined && response.status !== 204 && response.status !== 304 && !Object.keys(headers).some((name) => /^(?:content-length|transfer-encoding)$/i.test(name))) headers['Content-Length'] = String(length);
            res.writeHead(response.status, headers);
          });
        } catch (streamErr) {
          console.error('[pledgestack] Stream pipe error:', streamErr);
        }
        res.end();
      } else {
        res.end();
      }
    } catch (err) {
      // The client went away while sending or receiving: nobody to answer, nothing to fix.
      if (req.destroyed && !req.complete && (err as NodeJS.ErrnoException)?.code === 'ECONNRESET') return;
      console.error('[pledgestack] Request error:', err);
      // Details only in dev mode with NODE_ENV not production (see showErrorDetails).
      const showDetails = showErrorDetails(isDev);
      const errorHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Internal Server Error</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0a0a0a; color: #e0e0e0; min-height: 100vh; display: flex; align-items: center; justify-content: center; }
    .container { text-align: center; max-width: 600px; padding: 2rem; }
    .status { font-size: 6rem; font-weight: 700; color: #ff4444; line-height: 1; }
    .title { font-size: 1.5rem; margin: 1rem 0; color: #fff; }
    .message { color: #999; font-size: 1rem; margin-bottom: 2rem; }
    a { color: #3b82f6; text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <main class="container">
    <div class="status">500</div>
    <h1 class="title">Internal Server Error</h1>
    <p class="message">Something went wrong on the server.</p>
    ${showDetails ? `<pre style="text-align:left;background:#1a1a1a;padding:1rem;border-radius:8px;overflow:auto;font-size:0.85rem;color:#ff6b6b;">${String(err).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')}</pre>` : ''}
    <p><a href="/">Go home</a></p>
  </main>
</body>
</html>`;
      writeError(res, 500, errorHtml, 'text/html; charset=utf-8');
    }
  };
  const onion = config.onion;
  const onionOnly = isOnionOnly(config);
  const server: Server = onionOnly
    ? createServer(makeListener(siteOrigin, true))
    : tls ? createHttpsServer({ key: tls.key, cert: tls.cert }, makeListener(siteOrigin, false)) : createServer(makeListener(siteOrigin, false));
  // A clearnet site with an onion service: a second listener, for Tor only.
  const onionServer: Server | null = onion && !onionOnly ? createServer(makeListener(onion.address, true)) : null;

  const wsUpgrade = createWsUpgradeHandler({
    routes: wsRoutes,
    // app/ws/<name>/route.ts default exports, for `pledge dev` and `pledge start`.
    resolveRoute: resolveWsRoute,
    allowedOrigins: config.cors?.origins ?? [],
    authenticate: wsAuthenticate,
    loadWs: wsLoader,
  });

  // WebSocket upgrade handler — supports HMR proxy and app WebSocket routes
  const onUpgrade = (origin: string, viaOnion: boolean) => (req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    const upgradeUrl = req.url ?? '';
    // Upgrades bypass the request listener, so its host check must be
    // repeated here (dev HMR sockets included).
    if (!answersTo(req.headers['host'], viaOnion)) {
      socket.end('HTTP/1.1 421 Misdirected Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    if (countryRefusal(req, viaOnion)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    // PledgePack HMR
    if (upgradeUrl.includes('/__pledge_hmr')) {
      if (!proxyTarget) socket.destroy();
      else if (bundlerReady) bundlerReady.then(() => proxyUpgrade(req, socket, head, proxyTarget), () => socket.destroy());
      else proxyUpgrade(req, socket, head, proxyTarget);
      return;
    }
    // Vite HMR
    if (upgradeUrl.includes('/__vite') || upgradeUrl.includes('/__vite_hmr')) {
      if (proxyTarget) proxyUpgrade(req, socket, head, proxyTarget);
      else socket.destroy();
      return;
    }
    // App WebSocket routes (ws://host/ws/*)
    if (upgradeUrl.startsWith('/ws/')) {
      void (async () => {
        try {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
          const url = requestUrl(req.url, origin);
          // Rate limit and app middleware, as for any other request.
          const refused = await checkWsUpgrade({ url, headers, remoteAddress: viaOnion ? onionPeer(req.socket) : req.socket.remoteAddress });
          if (refused) {
            socket.end(`HTTP/1.1 ${refused.status} ${refused.text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
            return;
          }
          await wsUpgrade(req, socket, head, trustedOrigins(origin, config, isDev));
        } catch (err) {
          console.error('[pledgestack] WebSocket upgrade failed:', err);
          socket.destroy();
        }
      })();
      return;
    }
    // Unknown upgrade target — don't leave the socket dangling.
    socket.destroy();
  };
  server.on('upgrade', onUpgrade(siteOrigin, onionOnly));
  if (onionServer && onion) onionServer.on('upgrade', onUpgrade(onion.address, true));

  const onListening = async () => {
    if (!listen) console.log('[pledgestack] PledgeJS server ready');
    else if (onionOnly) console.log(`\n  PledgeJS ${isDev ? 'dev' : 'production'} onion service for ${siteOrigin}, Tor forwards to ${describeOnionListen(onion!.listen!)}\n`);
    else console.log(`\n  PledgeJS ${isDev ? 'dev' : 'production'} server running at ${scheme}://${hostname}:${port}\n`);

    // Restore fetch cache from KV store on startup (production only)
    if (!isDev) {
      try {
        const { initKvCache, restoreFromKV } = await import('./fetch-cache');
        await initKvCache();
        await restoreFromKV();
      } catch {
        // KV store not available — continue with empty cache
      }
    }
  };
  if (!listen) void onListening();
  else if (onionOnly) listenOnion(server, { listen: onion!.listen ?? 3080, circuitIds: onion!.circuitIds !== false }, () => void onListening());
  else server.listen(port, hostname, () => void onListening());
  if (listen && onionServer && onion) {
    listenOnion(onionServer, { listen: onion.listen ?? 3080, circuitIds: onion.circuitIds !== false }, () => {
      console.log(`  Onion service ${onion.address}: Tor forwards to ${describeOnionListen(onion.listen ?? 3080)}\n`);
    });
    // One server to close: closing the main one closes the onion listener too.
    server.on('close', () => onionServer.close());
    shutdownServers.push(onionServer);
  }

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n  [pledgestack] Port ${port} is already in use. Try a different port with --port.\n`);
    } else {
      console.error(`\n  [pledgestack] Server error:`, err);
    }
    process.exit(1);
  });

  // In dev it waits for the bundler: loading the file registers the module
  // hooks, which keep the access token the bundler's start has just set.
  Promise.resolve(isDev ? bundlerReady?.catch(() => {}) : undefined).then(() => loadInstrumentation(config, server, isDev, pledgepackPort, adapter)).then(
    () => { startup = 'done'; },
    (err) => {
      startup = 'failed';
      console.error(`[pledgestack] ${config.appDir}/instrumentation.ts failed${isDev ? '' : ', so /ready answers 503'}:`, err);
    },
  );

  // Register server with graceful shutdown (push to array captured by closure)
  shutdownServers.push(server);
  // A closed server no longer needs its signal handlers (tests, embedding).
  server.on('close', () => shutdown.dispose());
  gracefulShutdowns.set(server, shutdown.shutdown);

  if (devWatcher) {
    const w = devWatcher;
    server.on('close', () => w.stop());
  }

  return server;
}

function describeOnionListen(listen: number | string): string {
  return typeof listen === 'number' ? `127.0.0.1:${listen}` : `unix socket ${listen}`;
}

const MODULE_EXTENSIONS = /\.(js|ts|tsx|jsx|mjs|cjs|css|json|png|jpg|jpeg|gif|svg|ico|woff2?|ttf|eot|wasm)$/;

const BUNDLER_PREFIXES = ['/src/', '/app/', '/node_modules/', '/@fs/', '/@id/', '/__pledge_hmr', '/__pledge_public/', '/__pledge_error'];

function shouldProxyToBundler(pathname: string): boolean {
  return BUNDLER_PREFIXES.some((prefix) => pathname.startsWith(prefix)) || MODULE_EXTENSIONS.test(pathname);
}

/** The bundler's own addresses, whatever the app's routes are. */
function isBundlerPath(pathname: string): boolean {
  return BUNDLER_PREFIXES.some((prefix) => pathname.startsWith(prefix)) || /^\/(?:__pledge|\.pledge)/.test(pathname);
}

/**
 * Headers for a request forwarded to the internal PledgePack dev server.
 * The access token is attached server-side and client-supplied copies are
 * dropped — the bundler must only ever see the proxy's token, never a
 * spoofed `?token=`/`pledge_token`/`x-pledge-token` from the client.
 */
export function bundlerProxyHeaders(req: IncomingMessage): Record<string, string | string[] | undefined> {
  const devToken = process.env.PLEDGEPACK_DEV_TOKEN;
  const headers: Record<string, string | string[] | undefined> = { ...req.headers };
  delete headers['x-pledge-token'];
  if (typeof headers.cookie === 'string') {
    const scrubbed = headers.cookie
      .split(';')
      .filter((c) => c.trim().split('=')[0] !== 'pledge_token')
      .join(';');
    if (scrubbed) headers.cookie = scrubbed; else delete headers.cookie;
  }
  if (devToken) headers['x-pledge-token'] = devToken;
  return headers;
}

/** Forwarded path with a client-supplied `?token=` stripped — auth rides the header only. */
export function bundlerProxyPath(rawUrl: string | undefined): string {
  const url = new URL(rawUrl ?? '/', 'http://internal');
  url.searchParams.delete('token');
  return url.pathname + url.search;
}

function proxyRequest(req: IncomingMessage, res: ServerResponse, target: string) {
  const proxyReq = httpRequest(target + bundlerProxyPath(req.url), {
    method: req.method,
    headers: bundlerProxyHeaders(req),
    timeout: 30000, // 30s timeout — prevents indefinite hang if bundler is stuck
  }, (proxyRes) => {
    res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
    proxyRes.pipe(res);
  });
  proxyReq.on('error', (err) => {
    console.error('[pledgestack] Proxy error:', err);
    if (!res.headersSent) {
      writeError(res, 502, 'Bad Gateway — bundler dev server unavailable');
    }
  });
  proxyReq.on('timeout', () => {
    console.error('[pledgestack] Proxy timeout — bundler dev server not responding');
    proxyReq.destroy();
    if (!res.headersSent) {
      writeError(res, 504, 'Gateway Timeout — bundler dev server not responding');
    }
  });
  req.pipe(proxyReq);
}

/**
 * The proxy answers the browser's handshake without extensions, so the
 * upstream must not negotiate any (a compressed frame would reach a browser
 * that never agreed to it, and the HMR filter reads plain frames).
 */
function withoutWsExtensions(headers: Record<string, string | string[] | undefined>): Record<string, string | string[] | undefined> {
  const out = { ...headers };
  for (const k of Object.keys(out)) if (k.toLowerCase() === 'sec-websocket-extensions') delete out[k];
  return out;
}

function proxyUpgrade(req: IncomingMessage, socket: import('node:stream').Duplex, _head: Buffer, target: string) {
  const targetUrl = new URL(target);
  const proxyReq = httpRequest({
    hostname: targetUrl.hostname,
    port: targetUrl.port,
    path: bundlerProxyPath(req.url),
    method: 'GET',
    headers: {
      ...withoutWsExtensions(bundlerProxyHeaders(req)),
      host: targetUrl.host,
    },
  });
  proxyReq.on('upgrade', (proxyRes, proxySocket: import('node:net').Socket, proxyHead: Buffer) => {
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\n` +
      `Upgrade: websocket\r\n` +
      `Connection: Upgrade\r\n` +
      `Sec-WebSocket-Accept: ${proxyRes.headers['sec-websocket-accept'] ?? ''}\r\n` +
      (proxyRes.headers['sec-websocket-protocol']
        ? `Sec-WebSocket-Protocol: ${proxyRes.headers['sec-websocket-protocol']}\r\n`
        : '') +
      `\r\n`
    );
    // pledgepack's HMR socket goes through a frame filter (hmr-filter.ts);
    // other upgrades (Vite) are piped as they are.
    const toClient = String(req.url ?? '').includes('/__pledge_hmr') ? createHmrFrameFilter() : null;
    if (toClient) {
      toClient.pipe(socket);
      if (proxyHead.length > 0) toClient.write(proxyHead);
      proxySocket.pipe(toClient);
    } else {
      if (proxyHead.length > 0) socket.write(proxyHead);
      proxySocket.pipe(socket);
    }
    socket.pipe(proxySocket);
    proxySocket.on('error', () => socket.destroy());
    socket.on('error', () => proxySocket.destroy());
    // A clean client close (FIN, not error) must also drop the upstream leg —
    // otherwise proxySocket stays half-open forever and bundler-side close()
    // waits on it indefinitely.
    socket.on('close', () => proxySocket.destroy());
  });
  proxyReq.on('response', (proxyRes) => {
    // Upstream answered the upgrade as a plain HTTP response — it doesn't
    // own WS on this path. Surface the refusal to the client and drop the
    // socket; leaving it open leaks a tracked connection per upgrade.
    socket.write(
      `HTTP/1.1 ${proxyRes.statusCode ?? 502} ${proxyRes.statusMessage ?? 'Bad Gateway'}\r\n` +
      'Content-Length: 0\r\n' +
      'Connection: close\r\n\r\n',
      () => socket.destroy(),
    );
    proxyRes.resume();
  });
  proxyReq.on('error', (err) => {
    console.error('[pledgestack] WebSocket proxy error:', err);
    socket.destroy();
  });
  proxyReq.end();
}

/**
 * `app/favicon.ico`, for an app without one in public/. The build copies it
 * into its output, which is all a deployed container may have.
 */
function appFavicon(config: PledgeConfig): SafePath | null {
  for (const dir of [config.appDir, join(config.outDir, 'public')]) {
    const file = trySafePath(join(config.rootDir, dir), 'favicon.ico');
    if (file && existsSync(file)) return file;
  }
  return null;
}

/**
 * Attempts to serve a static file from the public directory.
 */
/**
 * Request paths that were no public file a moment ago, per app. Pages ask for
 * the same missing file on every request, so in production a "no" is kept for
 * a second; a file added to public/ later is found after that.
 */
const notPublic = new WeakMap<PledgeConfig, Map<string, number>>();
const NOT_PUBLIC_MS = 1000;
const NOT_PUBLIC_MAX = 5000;
const NOT_PUBLIC_URL_MAX = 512;

function knownNotPublic(config: PledgeConfig, rawUrl: string): boolean {
  const until = notPublic.get(config)?.get(rawUrl);
  return until !== undefined && Date.now() < until;
}

function rememberNotPublic(config: PledgeConfig, rawUrl: string): void {
  if (rawUrl.length > NOT_PUBLIC_URL_MAX) return;
  let paths = notPublic.get(config);
  if (!paths) notPublic.set(config, paths = new Map());
  if (paths.size >= NOT_PUBLIC_MAX) paths.clear();
  paths.set(rawUrl, Date.now() + NOT_PUBLIC_MS);
}

function isFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

async function tryServeStatic(
  _req: IncomingMessage,
  res: ServerResponse,
  config: PledgeConfig,
  isDev = false,
): Promise<boolean> {
  const rawUrl = _req.url ?? '/';
  if (rawUrl === '/' || rawUrl.includes('/__pledge__/')) return false;
  // Files answer GET and HEAD only; other methods go on to the routes.
  if (_req.method !== 'GET' && _req.method !== 'HEAD') return false;
  // Only a path that passed every check below is ever remembered.
  if (!isDev && knownNotPublic(config, rawUrl)) return false;

  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(rawUrl, 'http://localhost').pathname);
  } catch {
    // Malformed percent-escape — a client error, not a server fault.
    writeError(res, 400, 'Bad Request');
    return true;
  }

  // Path traversal protection — reject paths containing .. or null bytes
  if (pathname.includes('..') || pathname.includes('\0')) {
    writeError(res, 403, 'Forbidden');
    return true;
  }

  // Dotfile protection — public/ contents are addressable verbatim, so a
  // stray .env/.git/.htaccess dropped into the directory would be served
  // raw. Deny every dot-segment except the standardized /.well-known/
  // (security.txt, ACME challenges), which is deliberately public.
  if (isBlockedDotPath(pathname)) {
    writeError(res, 404, 'Not Found');
    return true;
  }

  const publicDir = join(config.rootDir, config.publicDir);
  // ROADMAP goal 37: only a SafePath (contained in public/, no symlink
  // escape, no drive letters/NUL) reaches readFile.
  // Most requests are pages: one lookup says there is no such file, and the
  // symlink check (many lookups) runs only for a file that may be sent.
  const relative = pathname.replace(/^\/+/, '');
  let filePath = isFile(join(publicDir, relative)) ? trySafePath(publicDir, relative) : null;
  if (pathname === '/favicon.ico' && !(filePath && existsSync(filePath))) filePath = appFavicon(config);
  if (!filePath) {
    if (!isDev) rememberNotPublic(config, rawUrl);
    return false;
  }

  try {
    const info = await stat(filePath);
    if (!info.isFile()) return false;
    // The starter's contact address belongs to nobody here: no file is better.
    if (!isDev && pathname === '/.well-known/security.txt' && isPlaceholderSecurityTxt(await readFile(filePath, 'utf-8'))) return false;
    const ext = extname(filePath).toLowerCase();
    const contentType = getMimeType(filePath);

    // ETag from size and mtime: a 304 answers before the file is read.
    const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const ifNoneMatch = _req.headers['if-none-match'];
    // The date is only asked when the client sent no ETag (RFC 9110 §13.2.2).
    const current = typeof ifNoneMatch === 'string' ? isETagMatch(ifNoneMatch, etag) : notModifiedSince(_req.headers['if-modified-since'], info.mtimeMs);
    if (current) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': publicCacheControl(filePath), ...(isCompressibleType(contentType) ? { Vary: 'Accept-Encoding' } : {}) });
      res.end();
      return true;
    }

    // Build response headers
    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Content-Length': String(info.size),
      ETag: etag,
      'Last-Modified': info.mtime.toUTCString(),
    };

    // Add security headers for script/style assets
    if (ext === '.js' || ext === '.mjs' || ext === '.css') {
      Object.assign(headers, staticAssetHeaders(extname(filePath)));
    }

    // SVG can carry <script> — served as image/svg+xml from our origin it
    // executes in first-party context when navigated to directly. Public
    // dirs accumulate uploaded/committed files, so neutralize scripting on
    // the response itself. Embedded <img> use is unaffected (SVG in image
    // context never runs scripts anyway).
    if (ext === '.svg') {
      headers['Content-Security-Policy'] = "script-src 'none'; object-src 'none'";
    }

    // Cache-Control: immutable only for fingerprinted names; unhashed files
    // (logo.png, favicon.ico) revalidate so a redeploy is picked up.
    headers['Cache-Control'] = publicCacheControl(filePath);

    // The same default security headers as every other response (CSP,
    // X-Frame-Options, nosniff, isolation): public/ files are served from the
    // site's own origin, so an uploaded or committed .html must not run
    // without them. Inline scripts in static HTML stay allowed by hash.
    const isHttps = (_req.socket as { encrypted?: boolean }).encrypted === true
      || (isRemoteTrusted(_req.socket.remoteAddress ?? '', config.trustedProxies) && _req.headers['x-forwarded-proto'] === 'https');
    const isHtml = contentType.includes('text/html');
    // HTML is read whole: its inline scripts are hashed for the CSP.
    const html = isHtml ? await readFile(filePath) : undefined;
    const scriptHashes = html ? await inlineScriptHashes(html.toString('utf8')) : undefined;
    if (html) headers['Content-Length'] = String(html.length);
    const secured = applySecurityHeaders(headers, config, isHttps, { scriptHashes });
    await sendPublicFile(_req, res, { path: filePath, size: info.size, mtimeMs: info.mtimeMs, contentType, headers: secured, content: html, compress: !isDev && config.compression !== false });
    return true;
  } catch {
    return false;
  }
}
