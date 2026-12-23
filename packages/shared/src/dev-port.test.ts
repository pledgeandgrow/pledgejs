import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:net';
import { bundlerHostname, PortInUseError, probePort, startOnBundlerPort } from './dev-port';

const host = '127.0.0.1';
const servers: Server[] = [];
const listen = (port: number) => new Promise<number>((resolve, reject) => {
  const s = createServer();
  s.once('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EADDRINUSE' ? new PortInUseError(port, host) : e));
  s.listen(port, host, () => { servers.push(s); resolve((s.address() as { port: number }).port); });
});
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
});

describe('the port of the bundler', () => {
  it('two apps that start at the same moment get different ports', async () => {
    const ports = await Promise.all(Array.from({ length: 8 }, () => startOnBundlerPort({ hostname: host }, listen)));
    expect(new Set(ports).size).toBe(8);
  });

  it('takes another port when the chosen one is gone at the time it binds', async () => {
    const tried: number[] = [];
    const port = await startOnBundlerPort({ hostname: host }, async (p) => {
      tried.push(p);
      if (tried.length === 1) await listen(p); // another program was faster
      return listen(p);
    });
    expect(tried).toHaveLength(2);
    expect(port).toBe(tried[1]);
  });

  it('keeps a configured port, and names the setting when it is taken', async () => {
    const taken = await listen(0);
    const started: number[] = [];
    const start = async (p: number) => { started.push(p); return p; };
    await expect(startOnBundlerPort({ hostname: host, configured: taken }, start)).rejects.toThrow(/already in use.*pledgepack\.devServer\.port/);
    expect(started).toEqual([]);
    const free = await probePort(host, 0);
    expect(await startOnBundlerPort({ hostname: host, configured: free }, start)).toBe(free);
  });

  it('never takes the port of the app', async () => {
    await expect(startOnBundlerPort({ hostname: host, configured: 3001, appPort: 3001 }, async (p) => p)).rejects.toThrow(/both the app's port/);
  });

  it('other errors are not tried again', async () => {
    let n = 0;
    await expect(startOnBundlerPort({ hostname: host }, async () => { n++; throw new Error('no binary'); })).rejects.toThrow('no binary');
    expect(n).toBe(1);
  });

  it('stays on loopback when the app is open to the network', () => {
    expect(['0.0.0.0', '::', '192.168.1.5', 'box.local'].map((h) => bundlerHostname(h))).toEqual([host, host, host, host]);
    expect(['localhost', '127.0.0.1', '::1', undefined].map((h) => bundlerHostname(h))).toEqual(['localhost', '127.0.0.1', '::1', 'localhost']);
  });
});
