/**
 * The bundler's dev server listens on a port of its own, behind the app's.
 * Without a configured port a free one is taken, so several `pledge dev`
 * can run at once.
 */

/** Something else listens on the port (`EADDRINUSE`). */
export class PortInUseError extends Error {
  readonly name = 'PortInUseError';
  constructor(readonly port: number, readonly hostname: string) {
    super(`Port ${port} on ${hostname} is already in use`);
  }
}

/** The address the bundler listens on: never the network, also when the app does (`--hostname 0.0.0.0`). */
export function bundlerHostname(hostname = 'localhost'): string {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host) ? hostname : '127.0.0.1';
}

/** Binds `port` for a moment (0: any free one); gives the port, or throws `PortInUseError`. */
export async function probePort(hostname: string, port: number): Promise<number> {
  const { createServer } = await import('node:net');
  return new Promise((resolve, reject) => {
    const tester = createServer();
    tester.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') reject(new PortInUseError(port, hostname));
      // Another error is not "taken": the real start reports it better.
      else resolve(port);
    });
    tester.listen(port, hostname, () => {
      const bound = (tester.address() as { port: number }).port;
      tester.close(() => resolve(bound));
    });
  });
}

const ATTEMPTS = 10;

/**
 * Starts a bundler's dev server on `configured`, or on a free port. `start`
 * throws `PortInUseError` when the port is taken by the time it binds: two
 * apps can pick the same one at the same moment, so another is tried. The
 * app's own port is never used.
 */
export async function startOnBundlerPort<T>(
  opts: { hostname: string; configured?: number; appPort?: number },
  start: (port: number) => Promise<T>,
): Promise<T> {
  const { hostname, configured, appPort } = opts;
  if (configured) {
    if (configured === appPort) {
      throw new Error(`Port ${configured} is both the app's port and pledgepack.devServer.port in pledge.config.ts. Change one, or remove devServer.port: a free port is then used.`);
    }
    try {
      await probePort(hostname, configured);
      return await start(configured);
    } catch (err) {
      if (!(err instanceof PortInUseError)) throw err;
      throw new Error(`${err.message}. It is set as pledgepack.devServer.port in pledge.config.ts: stop the program that uses it, choose another, or remove the setting to use a free port.`, { cause: err });
    }
  }
  for (let attempt = 1; ; attempt++) {
    const port = await probePort(hostname, 0);
    if (port === appPort) continue;
    try {
      return await start(port);
    } catch (err) {
      if (!(err instanceof PortInUseError) || attempt >= ATTEMPTS) throw err;
    }
  }
}
