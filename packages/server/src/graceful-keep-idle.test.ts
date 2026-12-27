/**
 * `pledge start --reload` retires a worker with `keepIdleConnections`: an idle
 * keep-alive socket stays open after the listener closes, so a client that
 * reuses it is answered (with `Connection: close`) instead of reset.
 */
import { createServer, Agent, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { setupGracefulShutdown } from './graceful-shutdown';

function get(port: number, agent: Agent): Promise<{ status: number; connection: string | undefined }> {
  return new Promise((resolve, reject) => {
    const req = request({ port, host: '127.0.0.1', path: '/', agent }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, connection: res.headers.connection }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function setup(keepIdleConnections: boolean) {
  const servers: Server[] = [];
  let exited = false;
  const shutdown = setupGracefulShutdown({ servers, keepIdleConnections, logger: () => {}, exit: () => { exited = true; } });
  const server = createServer((req, res) => { shutdown.trackRequest(req, res); res.end('ok'); });
  server.keepAliveTimeout = 2500;
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const port = (server.address() as AddressInfo).port;
  return { shutdown, server, agent, port, exited: () => exited };
}

describe('graceful shutdown: keepIdleConnections', () => {
  it('answers a request sent on an idle keep-alive socket after the listener closed', { timeout: 15_000 }, async () => {
    const { shutdown, agent, port, exited } = await setup(true);
    try {
      expect((await get(port, agent)).status).toBe(200);
      const done = shutdown.shutdown('reload');
      await new Promise((r) => setTimeout(r, 100));
      // Same socket (the agent keeps one), after the listener closed.
      const second = await get(port, agent);
      expect(second).toEqual({ status: 200, connection: 'close' });
      await done;
      expect(exited()).toBe(true);
    } finally {
      shutdown.dispose();
      agent.destroy();
    }
  });

  it('without it, the idle socket is closed at once (the default for a single server)', async () => {
    const { shutdown, agent, port } = await setup(false);
    try {
      expect((await get(port, agent)).status).toBe(200);
      await shutdown.shutdown('SIGTERM');
      await expect(get(port, agent)).rejects.toThrow();
    } finally {
      shutdown.dispose();
      agent.destroy();
    }
  });
});
