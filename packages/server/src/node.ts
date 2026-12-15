import { createServer, type IncomingMessage, type ServerResponse, type Server, request as httpRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { join, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { timingSafeEqualStr, inlineScriptHashes, trySafePath } from 'pledgestack-shared';
import type { PledgeConfig, BundlerAdapter } from 'pledgestack-shared';
import { createRequestHandler } from './handler';
import { tryServePledgeVirtual, tryServeRouterModule } from './virtual-modules';
import { loadInstrumentation } from './instrumentation';
import { compressResponse } from 'pledgestack-core';
import { applySecurityHeaders } from './security-headers';
import { applyLoggingPrivacy } from './observability';
import { staticAssetHeaders } from './mime-types';
import { createHealthCheck } from './health';
import { createMetricsCollector, createMetricsMiddleware } from './metrics';
import { validateHost } from './dns-rebinding';
import { isRemoteTrusted } from './trusted-proxy';
import { setupGracefulShutdown } from './graceful-shutdown';
import { createMaintenanceGate, isMaintenanceExempt, maintenanceResponse } from './maintenance';
import { createWsUpgradeHandler, type WsRouteHandler, type WsUpgradeOptions } from './ws-upgrade';
import { createHMRWatcher, type HMRWatcher } from './hmr';
import { createHmrFrameFilter } from './hmr-filter';
import { prewarmDevSsr } from './dev-prewarm';
import type { RuntimeCsp } from './runtime-security';

export interface NodeServerOptions {
  config: PledgeConfig;
  port?: number;
  hostname?: string;
  isDev?: boolean;
  /** Bundler dev server port for proxying module/asset/HMR requests */
  pledgepackPort?: number;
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
  const segments = pathname.split('/').filter(Boolean);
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
): void {
  res.writeHead(status, {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(body);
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

export function startNodeServer(options: NodeServerOptions) {
  const { config, port = 3000, hostname = 'localhost', isDev = false, pledgepackPort, adapter, wsRoutes = {}, wsAuthenticate, wsLoader, runtimeCsp = {}, bundlerReady, https: tls, onShutdown = [] } = options;
  const scheme = tls ? 'https' : 'http';
  // The caller reports a failed bundler start; here it only gates requests.
  bundlerReady?.catch(() => {});
  if (isDev && bundlerReady) {
    const jsxImportSource = config.render === 'html' ? 'pledgestack/html' : undefined;
    if (pledgepackPort && (!adapter || adapter.name === 'pledgepack')) {
      // pledgepack transforms SSR modules (goal 109): warm once it answers.
      const transformServer = { port: pledgepackPort, hostname: config.pledgepack?.devServer?.host };
      bundlerReady.then(() => prewarmDevSsr(config.rootDir, { jsxImportSource, transformServer }), () => {});
    } else {
      void prewarmDevSsr(config.rootDir, { jsxImportSource });
    }
  }
  // Dev adds pledgepack's HMR policy (CONTRACT §6).
  const trustedTypesPolicies = runtimeCsp.trustedTypesPolicies ?? (isDev ? ['pledge', 'pledge#hmr'] : ['pledge']);
  const { handler, invalidate, resolveWsRoute } = createRequestHandler({ config, isDev, pledgepackPort, adapter });
  // ROADMAP goal 58: truncated (or omitted) client IPs in framework logs.
  applyLoggingPrivacy(config);

  // Dev-mode SSR invalidation: the handler's module loader caches transformed
  // modules per request context, but nothing cleared it on file change — edits
  // were invisible until server restart. The bundler's own watcher covers
  // client HMR; this covers the Node-side SSR module graph. Watches rootDir
  // (not just appDir) so routes importing lib/, components/, or config files
  // outside the app dir also invalidate; createHMRWatcher ignores
  // .pledge-cache writes so transform output doesn't retrigger invalidation.
  let devWatcher: HMRWatcher | null = null;
  if (isDev) {
    try {
      devWatcher = createHMRWatcher({
        watchDir: config.rootDir,
        onChange: () => invalidate(),
      });
      devWatcher.start();
    } catch {
      // Recursive fs.watch unavailable (unsupported platform/fs) — dev SSR
      // serves stale modules until restart; client HMR still works.
      devWatcher = null;
    }
  }

  const proxyTarget = pledgepackPort ? `http://${hostname}:${pledgepackPort}` : null;

  // Set up health check endpoint
  const healthCheck = createHealthCheck({ path: '/health' });

  // Set up metrics collection
  const metricsCollector = createMetricsCollector();
  const metricsMiddleware = createMetricsMiddleware(metricsCollector);

  // Set up graceful shutdown with request tracking
  const shutdownServers: Server[] = [];
  const shutdown = setupGracefulShutdown({
    servers: shutdownServers,
    onShutdown,
    drainDelayMs: options.shutdownDrainMs ?? (parseInt(process.env.PLEDGE_SHUTDOWN_DRAIN_MS ?? '0', 10) || 0),
    ...(options.shutdownExit ? { exit: options.shutdownExit } : {}),
  });

  // ROADMAP-2 goal 190: `pledge maintenance on` answers 503 everywhere but the probes.
  const maintenance = createMaintenanceGate(config.rootDir);

  const listener = async (req: IncomingMessage, res: ServerResponse) => {
    // Track in-flight request for graceful shutdown
    shutdown.trackRequest(req, res);

    if (bundlerReady) {
      try {
        await bundlerReady;
      } catch {
        writeError(res, 503, 'The bundler dev server failed to start');
        return;
      }
    }

    try {
      const url = new URL(req.url ?? '/', `${scheme}://${hostname}:${port}`);

      // DNS rebinding protection in dev mode
      if (isDev) {
        const host = req.headers['host'];
        if (!validateHost(host)) {
          writeError(res, 403, 'DNS rebinding detected');
          return;
        }
      }

      // Liveness: the process is up (ROADMAP-2 goal 182).
      if (url.pathname === '/health') {
        const result = await healthCheck.handler();
        res.writeHead(result.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(result.body);
        return;
      }

      // Readiness: 503 once shutdown has started, so load balancers stop
      // sending new traffic while in-flight requests finish.
      if (url.pathname === '/ready') {
        const ready = !shutdown.isShuttingDown();
        res.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ status: ready ? 'ready' : 'shutting-down' }));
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
      if (url.pathname === '/metrics') {
        const metricsToken = process.env.PLEDGE_METRICS_TOKEN;
        if (metricsToken) {
          const auth = req.headers['authorization'];
          if (typeof auth !== 'string' || !timingSafeEqualStr(auth, `Bearer ${metricsToken}`)) {
            writeError(res, 401, 'Unauthorized');
            return;
          }
        }
        const metrics = JSON.stringify(metricsCollector.export(), null, 2);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(metrics);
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

      if (await tryServePledgeVirtual(req, res, config, isDev, pledgepackPort)) return;

      if (tryServeRouterModule(req, res, config)) return;

      if (proxyTarget && shouldProxyToBundler(url.pathname)) {
        proxyRequest(req, res, proxyTarget);
        return;
      }

      if (await tryServeStatic(req, res, config)) return;

      // Read the request body for any method that can carry one, preserving
      // raw bytes as a Buffer so binary/multipart uploads aren't corrupted by
      // UTF-8 decoding (the handler accepts string | Buffer). GET/HEAD never
      // have a body. (Previously only POST/PUT/PATCH were read, and always
      // UTF-8-stringified, dropping DELETE bodies and mangling uploads.)
      // Enforce a max body size to prevent memory exhaustion from oversized
      // POSTs (default 1MB, configurable via PLEDGE_MAX_BODY_SIZE in bytes).
      const MAX_BODY_SIZE = parseInt(process.env.PLEDGE_MAX_BODY_SIZE ?? '1048576', 10);
      let body: Buffer | null = null;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const chunks: Buffer[] = [];
        let totalSize = 0;
        for await (const chunk of req) {
          totalSize += (chunk as Buffer).length;
          if (totalSize > MAX_BODY_SIZE) {
            writeError(res, 413, 'Request body too large');
            return;
          }
          chunks.push(chunk as Buffer);
        }
        body = chunks.length > 0 ? Buffer.concat(chunks) : null;
      }

      const metricsStartTime = metricsMiddleware.requestStart(req.method ?? 'GET', url.pathname);
      const remoteAddress = req.socket.remoteAddress;
      const response = await handler({ url, method: req.method ?? 'GET', headers: req.headers as Record<string, string>, body, remoteAddress });
      metricsMiddleware.requestEnd(req.method ?? 'GET', url.pathname, response.status, metricsStartTime);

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
            scriptSrc: [`http://${hostname}:${pledgepackPort}`, `http://localhost:${pledgepackPort}`, 'https://esm.sh'],
            connectSrc: [
              `http://${hostname}:${pledgepackPort}`, `http://localhost:${pledgepackPort}`,
              `ws://${hostname}:${pledgepackPort}`, `ws://localhost:${pledgepackPort}`,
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

      if (typeof response.body === 'string') {
        if (response.isBase64) {
          // Binary content carried as base64 — decode to bytes and send as-is
          // (no text compression). This branch was previously unreachable, so
          // every binary response (OG images, downloads) sent an empty body.
          responseBody = Buffer.from(response.body, 'base64');
        } else {
          const acceptEncoding = req.headers['accept-encoding'] as string | undefined;
          // BREACH mitigation: HTTP-level compression of a body containing a
          // secret + attacker-reflected input leaks the secret via length
          // side-channel. Responses that mutate credentials (Set-Cookie) are
          // the riskiest class — they're the moments apps also render
          // token-bearing HTML — so they skip compression entirely. The
          // framework's own `pledge_at` / `__Host-pledge_at` action-token cookie is exempt: it is
          // a constant anti-CSRF marker, not a user credential. Steady pages
          // without credential Set-Cookie still compress.
          // config.compression === false is the global opt-out.
          const credentialMutation = (response.cookies ?? []).some(
            (c) => !c.startsWith('pledge_at=') && !c.startsWith('__Host-pledge_at='),
          );
          const compressionEnabled = config.compression !== false && !credentialMutation;
          if (acceptEncoding && compressionEnabled) {
            const { body: compressed, encoding } = compressResponse(response.body, acceptEncoding);
            if (encoding) {
              responseBody = compressed;
              headers['Content-Encoding'] = encoding;
              headers['Vary'] = headers['Vary'] ? `${headers['Vary']}, Accept-Encoding` : 'Accept-Encoding';
            } else {
              responseBody = response.body;
            }
          } else {
            responseBody = response.body;
          }
        }
      }

      res.writeHead(response.status, headers);
      if (req.method === 'HEAD') {
        // HEAD must return headers only — Content-Length still reflects the
        // would-be body, but nothing is written to the socket.
        res.end();
      } else if (responseBody !== null) {
        res.end(responseBody);
      } else if (response.body && typeof response.body !== 'string') {
        // ReadableStream body — pipe it through with backpressure handling.
        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            // Respect backpressure: if res.write returns false, wait for drain.
            if (!res.write(value)) {
              await new Promise<void>((resolve) => res.once('drain', () => resolve()));
            }
          }
        } catch (streamErr) {
          // Client disconnect or write error — cancel the reader to avoid leaks.
          try { await reader.cancel(); } catch { /* already closed */ }
          console.error('[pledgestack] Stream pipe error:', streamErr);
        }
        res.end();
      } else {
        res.end();
      }
    } catch (err) {
      console.error('[pledgestack] Request error:', err);
      const isDev = process.env.NODE_ENV !== 'production';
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
  <div class="container">
    <div class="status">500</div>
    <h1 class="title">Internal Server Error</h1>
    <p class="message">Something went wrong on the server.</p>
    ${isDev ? `<pre style="text-align:left;background:#1a1a1a;padding:1rem;border-radius:8px;overflow:auto;font-size:0.85rem;color:#ff6b6b;">${String(err).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')}</pre>` : ''}
    <p><a href="/">Go home</a></p>
  </div>
</body>
</html>`;
      writeError(res, 500, errorHtml, 'text/html; charset=utf-8');
    }
  };
  const server: Server = tls ? createHttpsServer({ key: tls.key, cert: tls.cert }, listener) : createServer(listener);

  const wsUpgrade = createWsUpgradeHandler({
    routes: wsRoutes,
    // app/ws/<name>/route.ts default exports, for `pledge dev` and `pledge start`.
    resolveRoute: resolveWsRoute,
    allowedOrigins: config.cors?.origins ?? [],
    authenticate: wsAuthenticate,
    loadWs: wsLoader,
  });

  // WebSocket upgrade handler — supports HMR proxy and app WebSocket routes
  server.on('upgrade', (req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    const upgradeUrl = req.url ?? '';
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
      void wsUpgrade(req, socket, head);
      return;
    }
    // Unknown upgrade target — don't leave the socket dangling.
    socket.destroy();
  });

  server.listen(port, hostname, async () => {
    console.log(`\n  PledgeStack ${isDev ? 'dev' : 'production'} server running at ${scheme}://${hostname}:${port}\n`);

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
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n  [pledgestack] Port ${port} is already in use. Try a different port with --port.\n`);
    } else {
      console.error(`\n  [pledgestack] Server error:`, err);
    }
    process.exit(1);
  });

  loadInstrumentation(config, server, isDev).catch((err) => {
    console.error('[pledgestack] Instrumentation failed:', err);
  });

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

const MODULE_EXTENSIONS = /\.(js|ts|tsx|jsx|mjs|cjs|css|json|png|jpg|jpeg|gif|svg|ico|woff2?|ttf|eot|wasm)$/;

function shouldProxyToBundler(pathname: string): boolean {
  if (pathname.startsWith('/src/')) return true;
  if (pathname.startsWith('/app/')) return true;
  if (pathname.startsWith('/node_modules/')) return true;
  if (pathname.startsWith('/@fs/')) return true;
  if (pathname.startsWith('/@id/')) return true;
  if (pathname.startsWith('/__pledge_hmr')) return true;
  if (pathname.startsWith('/__pledge_public/')) return true;
  if (pathname.startsWith('/__pledge_error')) return true;
  if (MODULE_EXTENSIONS.test(pathname)) return true;
  return false;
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
 * Attempts to serve a static file from the public directory.
 */
async function tryServeStatic(
  _req: IncomingMessage,
  res: ServerResponse,
  config: PledgeConfig,
): Promise<boolean> {
  const rawUrl = _req.url ?? '/';
  if (rawUrl === '/' || rawUrl.includes('/__pledge__/')) return false;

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
  const filePath = trySafePath(publicDir, pathname.replace(/^\/+/, ''));
  if (!filePath) return false;

  try {
    const content = await readFile(filePath);
    const ext = extname(filePath);
    const contentType = getContentType(ext);

    // Generate ETag for cache validation
    const etag = 'W/"' + createHash('sha256').update(content).digest('hex').slice(0, 16) + '"';

    // Check If-None-Match for 304 Not Modified
    const ifNoneMatch = _req.headers['if-none-match'];
    if (ifNoneMatch && ifNoneMatch === etag) {
      res.writeHead(304, { ETag: etag });
      res.end();
      return true;
    }

    // Build response headers
    const headers: Record<string, string> = {
      'Content-Type': contentType,
      ETag: etag,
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

    // Cache-Control: immutable for hashed assets, short cache for HTML
    if (ext === '.html' || ext === '') {
      headers['Cache-Control'] = 'no-cache, must-revalidate';
    } else if (ext.match(/\.(js|mjs|css|woff2?|ttf|otf|png|jpg|jpeg|gif|svg|ico|webp|avif)$/)) {
      // Hashed assets (common with bundlers) — cache for 1 year
      headers['Cache-Control'] = 'public, max-age=31536000, immutable';
    } else {
      headers['Cache-Control'] = 'public, max-age=3600';
    }

    res.writeHead(200, headers);
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

function getContentType(ext: string): string {
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'application/javascript',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    // Plain text (incl. /.well-known/security.txt) — was octet-stream, which
    // some clients download instead of displaying.
    '.txt': 'text/plain; charset=utf-8',
  };
  return types[ext] ?? 'application/octet-stream';
}
