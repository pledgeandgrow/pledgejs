import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const lookupMock = vi.fn();
vi.mock('node:dns/promises', () => ({ lookup: (...args: unknown[]) => lookupMock(...args) }));

const { isSafeUrl, createSafeFetch } = await import('./ssrf');

async function listen(handler: Parameters<typeof createServer>[1]): Promise<{ server: Server; port: number }> {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: (server.address() as AddressInfo).port };
}

beforeEach(() => {
  lookupMock.mockReset();
});

describe('IP classification (PJK-13)', () => {
  it('blocks IPv4 embedded in NAT64, 6to4 and IPv4-compatible IPv6', async () => {
    for (const url of ['http://[64:ff9b::a9fe:a9fe]/', 'http://[2002:7f00:1::]/', 'http://[::a00:1]/']) {
      expect((await isSafeUrl(url)).safe, url).toBe(false);
    }
  });
  const blocked = [
    'http://[fe80::1]/',
    'http://[febf::1]/', // fe80::/10 upper end
    'http://[64:ff9b::7f00:1]/', // NAT64 of 127.0.0.1
    'http://[64:ff9b::a9fe:a9fe]/', // NAT64 of 169.254.169.254
    'http://[2002:7f00:1::]/', // 6to4 of 127.0.0.1
    'http://[2002:a00:1::]/', // 6to4 of 10.0.0.1
    'http://[::7f00:1]/', // IPv4-compatible 127.0.0.1
    'http://[::a00:1]/', // IPv4-compatible 10.0.0.1
    'http://224.0.0.1/',
    'http://239.255.255.250/',
    'http://255.255.255.255/',
    'http://240.0.0.1/',
    'http://198.18.0.1/',
    'http://198.19.255.255/',
    'http://[ff02::1]/',
    'http://[fec0::1]/',
  ];
  for (const url of blocked) {
    it(`blocks ${url}`, async () => {
      expect((await isSafeUrl(url)).safe).toBe(false);
    });
  }
  it('still allows ordinary public addresses', async () => {
    expect((await isSafeUrl('http://93.184.216.34/')).safe).toBe(true);
    expect((await isSafeUrl('http://[2606:4700::1111]/')).safe).toBe(true);
    expect((await isSafeUrl('http://[64:ff9b::5db8:d822]/')).safe).toBe(true); // NAT64 of a public IP
    expect((await isSafeUrl('http://198.20.0.1/')).safe).toBe(true);
  });
});

describe('DNS pinning (PJK-1)', () => {
  it('resolves once and connects to exactly the validated address', async () => {
    const { server, port } = await listen((_req, res) => res.end('ok'));
    try {
      lookupMock.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);
      // A second lookup (if any) would point somewhere else entirely.
      lookupMock.mockResolvedValue([{ address: '10.0.0.1', family: 4 }]);
      const f = createSafeFetch({ allowLoopback: true });
      const res = await f(`http://pinned.example:${port}/`);
      expect(await res.text()).toBe('ok');
      expect(lookupMock).toHaveBeenCalledTimes(1);
    } finally {
      server.close();
    }
  });

  it('fails closed when DNS resolution fails', async () => {
    lookupMock.mockRejectedValue(new Error('ENOTFOUND'));
    const f = createSafeFetch();
    await expect(f('http://nowhere.example/')).rejects.toThrow(/SSRF blocked: DNS resolution failed/);
  });

  it('fails closed when DNS returns no addresses', async () => {
    lookupMock.mockResolvedValue([]);
    const f = createSafeFetch();
    await expect(f('http://empty.example/')).rejects.toThrow(/SSRF blocked/);
  });

  it('rejects when any resolved address is private', async () => {
    lookupMock.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ]);
    expect((await isSafeUrl('http://mixed.example/')).safe).toBe(false);
  });
});

describe('response limits (PJK-16)', () => {
  it('rejects bodies larger than maxResponseBytes (chunked)', async () => {
    const { server, port } = await listen((_req, res) => {
      res.write(Buffer.alloc(600));
      res.write(Buffer.alloc(600));
      res.end();
    });
    try {
      const f = createSafeFetch({ allowLoopback: true, maxResponseBytes: 1000 });
      await expect(f(`http://127.0.0.1:${port}/`)).rejects.toThrow(/exceeds 1000 bytes/);
    } finally {
      server.close();
    }
  });

  it('rejects early on an oversized Content-Length', async () => {
    const { server, port } = await listen((_req, res) => {
      res.setHeader('content-length', '5000');
      res.end(Buffer.alloc(5000));
    });
    try {
      const f = createSafeFetch({ allowLoopback: true, maxResponseBytes: 1000 });
      await expect(f(`http://127.0.0.1:${port}/`)).rejects.toThrow(/exceeds 1000 bytes/);
    } finally {
      server.close();
    }
  });

  it('allows bodies within the limit', async () => {
    const { server, port } = await listen((_req, res) => res.end(Buffer.alloc(1000)));
    try {
      const f = createSafeFetch({ allowLoopback: true, maxResponseBytes: 1000 });
      const res = await f(`http://127.0.0.1:${port}/`);
      expect((await res.arrayBuffer()).byteLength).toBe(1000);
    } finally {
      server.close();
    }
  });

  it('times out a server that never finishes', async () => {
    const { server, port } = await listen((_req, res) => {
      res.write('partial');
      // never end
    });
    try {
      const f = createSafeFetch({ allowLoopback: true, timeoutMs: 200 });
      await expect(f(`http://127.0.0.1:${port}/`)).rejects.toThrow(/timed out/);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
