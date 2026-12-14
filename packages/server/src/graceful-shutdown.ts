import type { Server, IncomingMessage, ServerResponse } from 'node:http';

export interface GracefulShutdownOptions {
  /** Timeout before forcing shutdown (default: 10000ms) */
  timeout?: number;
  /** Callbacks to run during shutdown */
  onShutdown?: Array<() => Promise<void> | void>;
  /** Logger function (default: console.log) */
  logger?: (msg: string) => void;
  /** Server instances to close */
  servers?: Server[];
  /**
   * ROADMAP-2 goal 182: ms to keep serving after the signal while readiness
   * already answers 503, so a load balancer stops routing here before the
   * listener closes (default 0).
   */
  drainDelayMs?: number;
  /** Process exit (default `process.exit`); injectable for tests and embedding. */
  exit?: (code: number) => void;
}

/**
 * Tracks in-flight requests so graceful shutdown can wait for them to complete.
 */
class RequestTracker {
  private inflight = new Set<IncomingMessage>();
  private drainWaiters: Array<() => void> = [];

  track(req: IncomingMessage, res: ServerResponse): void {
    this.inflight.add(req);
    res.on('finish', () => {
      this.inflight.delete(req);
      if (this.inflight.size === 0) {
        for (const waiter of this.drainWaiters) waiter();
        this.drainWaiters = [];
      }
    });
    res.on('close', () => {
      this.inflight.delete(req);
      if (this.inflight.size === 0) {
        for (const waiter of this.drainWaiters) waiter();
        this.drainWaiters = [];
      }
    });
  }

  get count(): number {
    return this.inflight.size;
  }

  /** Returns a promise that resolves when all in-flight requests complete */
  waitForDrain(): Promise<void> {
    if (this.inflight.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.drainWaiters.push(resolve);
    });
  }
}

const SHUTDOWN_HOOKS = Symbol.for('pledgestack.shutdownHooks');

/**
 * Registers a process-wide shutdown hook (ROADMAP-2 goal 182), run by every
 * graceful shutdown after in-flight requests finish â€” e.g.
 * `onShutdown(() => queue.shutdown())` in app code so running jobs complete.
 * Returns an unregister function.
 */
export function onShutdown(fn: () => Promise<void> | void): () => void {
  const g = globalThis as { [SHUTDOWN_HOOKS]?: Set<() => Promise<void> | void> };
  const hooks = (g[SHUTDOWN_HOOKS] ??= new Set());
  hooks.add(fn);
  return () => { hooks.delete(fn); };
}

function registeredShutdownHooks(): Array<() => Promise<void> | void> {
  return [...((globalThis as { [SHUTDOWN_HOOKS]?: Set<() => Promise<void> | void> })[SHUTDOWN_HOOKS] ?? [])];
}

export function setupGracefulShutdown(options: GracefulShutdownOptions = {}) {
  const {
    timeout = 10000,
    onShutdown = [],
    logger = (msg) => console.log(`[pledgestack] ${msg}`),
    servers = [],
    drainDelayMs = 0,
    exit = (code: number) => process.exit(code),
  } = options;

  let shuttingDown = false;
  const tracker = new RequestTracker();

  /** Middleware to track in-flight requests. Call this for each request. */
  function trackRequest(req: IncomingMessage, res: ServerResponse): void {
    tracker.track(req, res);
    // A keep-alive client must not keep sending to an instance that is
    // going away: close the connection after this response.
    if (shuttingDown && !res.headersSent) res.setHeader('Connection', 'close');
  }

  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;

    logger(`Received ${signal}, starting graceful shutdown...`);

    const forceTimer = setTimeout(() => {
      logger('Graceful shutdown timed out, forcing exit');
      exit(1);
    }, timeout);
    forceTimer.unref?.();

    // Readiness already answers 503; give the load balancer time to notice.
    if (drainDelayMs > 0) await new Promise((r) => setTimeout(r, drainDelayMs));

    // Stop accepting new connections; idle keep-alive sockets are closed
    // now, busy ones after their response (Connection: close).
    for (const server of servers) {
      server.close();
      server.closeIdleConnections?.();
    }

    // Wait for in-flight requests to complete
    if (tracker.count > 0) {
      logger(`Waiting for ${tracker.count} in-flight request(s) to complete...`);
      await tracker.waitForDrain();
    }

    // Run shutdown hooks
    for (const fn of [...onShutdown, ...registeredShutdownHooks()]) {
      try {
        await fn();
      } catch (err) {
        logger(`Shutdown hook failed: ${err}`);
      }
    }

    clearTimeout(forceTimer);
    logger('Graceful shutdown complete');
    exit(0);
  }

  // Register named handlers so they can be removed if setupGracefulShutdown is
  // called again (tests, HMR). Without removal, multiple registrations stack
  // and multiple shutdown sequences fire on a single signal (#30).
  const onSigTerm = () => shutdown('SIGTERM');
  const onSigInt = () => shutdown('SIGINT');
  process.on('SIGTERM', onSigTerm);
  process.on('SIGINT', onSigInt);

  /** Remove the signal handlers registered by this call. Safe to call
   * multiple times. Use in tests / HMR disposal to avoid stacking handlers. */
  function dispose(): void {
    process.removeListener('SIGTERM', onSigTerm);
    process.removeListener('SIGINT', onSigInt);
  }

  return { shutdown, isShuttingDown: () => shuttingDown, trackRequest, getInflightCount: () => tracker.count, dispose };
}
