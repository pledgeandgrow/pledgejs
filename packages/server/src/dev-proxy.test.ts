import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer as createHttpServer, request as httpRequest, type Server, type IncomingMessage } from 'node:http';
import { connect as connectTcp } from 'node:net';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import type { PledgeConfig } from 'pledgestack-shared';
import { startNodeServer } from './node';

/**
 * Dev-server contract test (pledgepack/docs/CONNECTION.md).
 *
 * The split in dev mode:
 *   - the bundler dev server (PledgePack binary, or Vite) owns module
 *     transforms, HMR (including its WebSocket), and static client assets;
 *   - PledgeStack's own Node server owns SSR, API routes, and middleware —
 *     and proxies bundler-owned paths to the bundler port.
 *
 * Since the bundler is an external binary, this test pins the PledgeStack
 * half of the contract against a stub bundler dev server: exactly which
 * requests get proxied, and that the HMR WebSocket upgrade is forwarded.
 */

interface BundlerHit {
  url: string;
  upgrade?: string;
  token?: string;
  cookie?: string;
}

function get(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    // Connection: close — keep-alive sockets otherwise linger past server.close()
    // in afterAll and hang the hook on its 10s timeout.
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', headers: { connection: 'close', ...headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.on('listening', () => resolve((server.address() as AddressInfo).port));
    server.listen(0, '127.0.0.1');
  });
}

function sendUpgrade(port: number, path: string): Promise<void> {
  return new Promise((resolve) => {
    const socket = connectTcp(port, '127.0.0.1', () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          'Connection: Upgrade\r\n' +
          'Upgrade: websocket\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
          'Sec-WebSocket-Version: 13\r\n\r\n',
      );
    });
    // The proxied upgrade stays open (or dies) — we only care that it was
    // dispatched; give the proxy a beat to forward it, then close.
    setTimeout(() => {
      socket.destroy();
      resolve();
    }, 400);
  });
}

describe('dev server proxy contract (CONNECTION.md)', () => {
  let rootDir: string;
  let bundler: Server;
  let bundlerPort: number;
  let server: Server;
  let port: number;
  const bundlerHits: BundlerHit[] = [];

  beforeAll(async () => {
    // Stub bundler dev server — records every request it receives.
    bundler = createHttpServer((req: IncomingMessage, res) => {
      bundlerHits.push({
        url: req.url ?? '',
        upgrade: req.headers.upgrade as string | undefined,
        token: req.headers['x-pledge-token'] as string | undefined,
        cookie: req.headers.cookie as string | undefined,
      });
      res.writeHead(200, {
        'Content-Type': 'application/javascript',
        'X-Pledgepack-Schema-Version': '1',
      });
      res.end('/* bundler-transform */');
    });
    bundlerPort = await listen(bundler);

    rootDir = mkdtempSync(join(tmpdir(), 'pledge-devproxy-'));
    mkdirSync(join(rootDir, 'app'), { recursive: true });
    const config = {
      rootDir,
      appDir: 'app',
      publicDir: 'public',
      outDir: '.pledge',
      rsc: false,
      tailwind: false,
      output: 'standalone',
    } as PledgeConfig;

    server = startNodeServer({
      config,
      port: 0,
      hostname: '127.0.0.1',
      isDev: true,
      pledgepackPort: bundlerPort,
    });
    port = await new Promise<number>((resolve) => {
      server.on('listening', () => resolve((server.address() as AddressInfo).port));
    });
  });

  afterAll(async () => {
    // closeAllConnections first — close() waits for keep-alive/idle sockets
    // forever on Windows where idle drain can exceed the hook timeout.
    // closeAllConnections first — close() waits for keep-alive/idle sockets
    // forever on Windows where idle drain can exceed the hook timeout.
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    bundler.closeAllConnections?.();
    await new Promise<void>((resolve) => bundler.close(() => resolve()));
    rmSync(rootDir, { recursive: true, force: true });
  });

  it('proxies module/transform requests to the bundler dev server', async () => {
    const before = bundlerHits.length;
    const res = await get(port, '/app/page.tsx');
    expect(res.status).toBe(200);
    expect(res.body).toBe('/* bundler-transform */');
    expect(bundlerHits.length).toBe(before + 1);
    expect(bundlerHits[bundlerHits.length - 1].url).toBe('/app/page.tsx');
  });

  it('proxies module-asset requests (node_modules, /@fs, extension URLs)', async () => {
    for (const path of ['/node_modules/react/index.js', '/@fs/usr/x/lib.ts', '/src/main.js']) {
      const res = await get(port, path);
      expect(res.status).toBe(200);
      expect(res.body).toBe('/* bundler-transform */');
    }
  });

  it('does NOT proxy SSR page requests — PledgeStack handles HTML itself', async () => {
    const before = bundlerHits.length;
    const res = await get(port, '/', { accept: 'text/html' });
    // Empty app dir → PledgeStack answers (404/500) without touching the bundler.
    expect(res.body).not.toBe('/* bundler-transform */');
    expect(bundlerHits.length).toBe(before);
  });

  it('does NOT proxy API route requests', async () => {
    const before = bundlerHits.length;
    const res = await get(port, '/api/users');
    expect(res.body).not.toBe('/* bundler-transform */');
    expect(bundlerHits.length).toBe(before);
  });

  it('forwards the HMR WebSocket upgrade to the bundler (PledgePack owns HMR)', async () => {
    const before = bundlerHits.length;
    await sendUpgrade(port, '/__pledge_hmr');
    const hit = bundlerHits.slice(before).find((h) => h.url === '/__pledge_hmr');
    expect(hit).toBeDefined();
    expect(hit!.upgrade).toBe('websocket');
  });

  it('also forwards Vite HMR upgrades (bundler-agnostic contract)', async () => {
    const before = bundlerHits.length;
    await sendUpgrade(port, '/__vite_hmr');
    const hit = bundlerHits.slice(before).find((h) => h.url === '/__vite_hmr');
    expect(hit).toBeDefined();
    expect(hit!.upgrade).toBe('websocket');
  });

  it('destroys upgrade sockets for paths nothing owns (no dangling sockets)', async () => {
    const before = bundlerHits.length;
    await sendUpgrade(port, '/random-upgrade');
    expect(bundlerHits.slice(before).some((h) => h.url === '/random-upgrade')).toBe(false);
  });
});

describe('dev-proxy access token (PJ-71)', () => {
  it('bundlerProxyPath strips a client-supplied ?token=', async () => {
    const { bundlerProxyPath } = await import('./node');
    expect(bundlerProxyPath('/app/page.tsx?token=guessed&x=1')).toBe('/app/page.tsx?x=1');
    expect(bundlerProxyPath('/app/page.tsx')).toBe('/app/page.tsx');
    expect(bundlerProxyPath(undefined)).toBe('/');
  });

  it('bundlerProxyHeaders injects the server token and scrubs client auth copies', async () => {
    const prev = process.env.PLEDGEPACK_DEV_TOKEN;
    process.env.PLEDGEPACK_DEV_TOKEN = 'server-token-abc';
    try {
      const { bundlerProxyHeaders } = await import('./node');
      const out = bundlerProxyHeaders({
        headers: {
          host: 'x',
          'x-pledge-token': 'client-spoof',
          cookie: 'session=1; pledge_token=client-spoof; other=2',
        },
      } as never);
      expect(out['x-pledge-token']).toBe('server-token-abc');
      expect(out.cookie).toBe('session=1; other=2');
    } finally {
      if (prev === undefined) delete process.env.PLEDGEPACK_DEV_TOKEN;
      else process.env.PLEDGEPACK_DEV_TOKEN = prev;
    }
  });

  it('forwards the configured token on proxied module requests', async () => {
    const prev = process.env.PLEDGEPACK_DEV_TOKEN;
    process.env.PLEDGEPACK_DEV_TOKEN = 'proxy-token-xyz';
    const hits: Array<{ url: string; token?: string }> = [];
    const bundler = createHttpServer((req: IncomingMessage, res) => {
      hits.push({ url: req.url ?? '', token: req.headers['x-pledge-token'] as string | undefined });
      res.writeHead(200);
      res.end('ok');
    });
    await new Promise<void>((r) => bundler.listen(0, '127.0.0.1', r));
    const bundlerPort = (bundler.address() as AddressInfo).port;
    try {
      const rootDir = mkdtempSync(join(tmpdir(), 'pledge-token-proxy-'));
      mkdirSync(join(rootDir, 'app'), { recursive: true });
      const server = startNodeServer({
        config: { rootDir, appDir: 'app', publicDir: 'public', outDir: '.pledge', rsc: false, tailwind: false, output: 'standalone' } as PledgeConfig,
        port: 0,
        hostname: '127.0.0.1',
        isDev: true,
        pledgepackPort: bundlerPort,
      });
      const port = await new Promise<number>((resolve) => {
        server.on('listening', () => resolve((server.address() as AddressInfo).port));
      });
      try {
        await get(port, '/app/page.tsx');
        expect(hits.at(-1)?.token).toBe('proxy-token-xyz');
      } finally {
        server.closeAllConnections?.();
        await new Promise<void>((r) => server.close(() => r()));
        rmSync(rootDir, { recursive: true, force: true });
      }
    } finally {
      bundler.closeAllConnections?.();
      await new Promise<void>((r) => bundler.close(() => r()));
      if (prev === undefined) delete process.env.PLEDGEPACK_DEV_TOKEN;
      else process.env.PLEDGEPACK_DEV_TOKEN = prev;
    }
  });
});
