import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { PledgeConfig } from 'pledgestack-shared';
import { createRequestHandler } from './handler';
import { createEdgeHandler } from './edge';
import { startNodeServer } from './node';

/**
 * SECURITY-100 Section D/F/I — request-pipeline invariants that were
 * recorded as audits: body caps (33), x-forwarded-host / Host discipline
 * (35), Vary: Cookie on cacheable cookie responses (38), same-origin action
 * fetches (53), and platform headers read by listed files only (81).
 */

const packagesDir = fileURLToPath(new URL('../../', import.meta.url));

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) out.push(...sourceFiles(p));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(p);
    }
  }
  return out;
}

function allPackageSources(): string[] {
  const files: string[] = [];
  for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const src = join(packagesDir, pkg.name, 'src');
    try {
      files.push(...sourceFiles(src));
    } catch {
      // package without src/
    }
  }
  return files;
}

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  delete process.env.PLEDGE_MAX_BODY_SIZE;
  delete process.env.PLEDGE_SECRET;
});

function makeApp(routeJs: string): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-pipeaudit-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  mkdirSync(join(root, 'app', 'r'), { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(root, 'app', 'r', 'route.ts'), routeJs);
  mkdirSync(join(root, '.pledge', 'server', 'r'), { recursive: true });
  writeFileSync(join(root, '.pledge', 'server', 'r', 'route.js'), routeJs);
  return {
    rootDir: root,
    appDir: 'app',
    publicDir: 'public',
    outDir: '.pledge',
    defaultRuntime: 'node',
    rsc: false,
    tailwind: false,
    output: 'standalone',
    csrf: false,
    rateLimit: false,
  } as unknown as PledgeConfig;
}

const ECHO_ROUTE = `
export async function POST(req) {
  return new Response('ok', { headers: { 'content-type': 'text/plain' } });
}
`;

describe('SECURITY-100 #33: transport body caps', () => {
  it('edge transport rejects a declared oversize body with 413', async () => {
    process.env.PLEDGE_MAX_BODY_SIZE = '1024';
    const handle = createEdgeHandler({ config: makeApp(ECHO_ROUTE) });
    const res = await handle(new Request('https://app.example/r', { method: 'POST', body: 'x'.repeat(2048) }));
    expect(res.status).toBe(413);
  });

  it('edge transport stops a streamed (no Content-Length) body at the byte cap', async () => {
    process.env.PLEDGE_MAX_BODY_SIZE = '1024';
    const handle = createEdgeHandler({ config: makeApp(ECHO_ROUTE) });
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        if (pulled > 1000) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(512));
      },
    });
    const res = await handle(
      new Request('https://app.example/r', { method: 'POST', body: stream, duplex: 'half' } as RequestInit),
    );
    expect(res.status).toBe(413);
    // Stopped reading shortly after the cap instead of draining all 500 KiB.
    expect(pulled).toBeLessThan(10);
  });

  it('edge transport counts bytes, not UTF-16 code units', async () => {
    process.env.PLEDGE_MAX_BODY_SIZE = '1024';
    const handle = createEdgeHandler({ config: makeApp(ECHO_ROUTE) });
    // 400 three-byte chars = 1200 bytes but only 400 string characters.
    const stream = new Blob(['€'.repeat(400)]).stream();
    const res = await handle(
      new Request('https://app.example/r', { method: 'POST', body: stream, duplex: 'half' } as RequestInit),
    );
    expect(res.status).toBe(413);
  });

  it('node transport rejects bodies past PLEDGE_MAX_BODY_SIZE at the socket read', async () => {
    process.env.PLEDGE_MAX_BODY_SIZE = '1024';
    const server: Server = startNodeServer({ config: makeApp(ECHO_ROUTE), port: 0, hostname: '127.0.0.1' });
    const port = await new Promise<number>((resolve) => {
      server.on('listening', () => resolve((server.address() as AddressInfo).port));
    });
    try {
      const post = (size: number) =>
        new Promise<number>((resolve, reject) => {
          const r = httpRequest({ host: '127.0.0.1', port, path: '/r', method: 'POST' }, (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          });
          r.on('error', reject);
          r.end('x'.repeat(size));
        });
      expect(await post(4096)).toBe(413);
      expect(await post(16)).not.toBe(413);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('SECURITY-100 #35: x-forwarded-host / Host discipline', () => {
  it('no shipped source reads x-forwarded-host', () => {
    const offenders = allPackageSources().filter((f) =>
      /['"`]x-forwarded-host['"`]/i.test(readFileSync(f, 'utf-8')),
    );
    expect(offenders).toEqual([]);
  });

  it('the node server builds request URLs from its configured bind address, not the Host header', () => {
    const src = readFileSync(join(packagesDir, 'server', 'src', 'node.ts'), 'utf-8');
    // The origin is the operator's siteUrl or the bind address (request-origin.ts).
    // Each listener has a configured origin: siteUrl / the bind address, or
    // (onion mode) the configured onion address. The request never picks it.
    // A deployment with several names (Vercel) lists the origin of each: Host
    // picks one of those, and the next test checks that it can do no more.
    expect(src).toContain("const url = requestUrl(req.url, viaOnion ? origin : originOf(req.headers['host'], origin));");
    expect([...src.matchAll(/makeListener\(([^,)]+),/g)].map((m) => m[1]).sort()).toEqual(['onion.address', 'siteOrigin', 'siteOrigin', 'siteOrigin']);
    expect([...src.matchAll(/onUpgrade\(([^,)]+),/g)].map((m) => m[1]).sort()).toEqual(['onion.address', 'siteOrigin']);
    expect(src).toContain('requestOrigin({ scheme, siteUrl: isDev && !isOnionOnly(config) ? undefined : config.siteUrl, bindHostname: hostname, port })');
    const originSrc = readFileSync(join(packagesDir, 'server', 'src', 'request-origin.ts'), 'utf-8');
    expect(originSrc).not.toMatch(/\bheaders\b/);
    // The scheme comes from the server's own TLS option (`pledge dev --https`), never from the request.
    expect(src).toContain("const scheme = tls ? 'https' : 'http';");
    // The other two reads are the host allowlist's (dns-rebinding.ts): one for
    // requests, one for WebSocket upgrades (which bypass the listener).
    const hostReads = src.match(/req\.headers\[['"]host['"]\]|req\.headers\.host\b/g) ?? [];
    expect(hostReads).toHaveLength(3);
    expect(src).toContain("if (!answersTo(req.headers['host'], viaOnion) && (isDev || !HOST_EXEMPT.has(canonicalPath(url.pathname)))) {");
    expect(src).toContain("if (!answersTo(req.headers['host'], viaOnion)) {");
  });

  it('Host picks only among the origins the operator listed', async () => {
    const config = {
      ...makeApp("export async function GET(req) { return new Response(new URL(req.url).origin); }"),
      siteUrl: 'https://main.example',
      allowedHosts: ['preview.example', 'unlisted.example', 'constructor', '__proto__'],
    } as PledgeConfig;
    const server: Server = startNodeServer({ config, port: 0, hostname: '127.0.0.1', origins: { 'preview.example': 'https://preview.example' } });
    const port = await new Promise<number>((resolve) => {
      server.on('listening', () => resolve((server.address() as AddressInfo).port));
    });
    try {
      const get = (host: string) =>
        new Promise<[number, string]>((resolve, reject) => {
          const r = httpRequest({ host: '127.0.0.1', port, path: '/r', headers: { host } }, (res) => {
            let text = '';
            res.setEncoding('utf8').on('data', (c: string) => (text += c)).on('end', () => resolve([res.statusCode ?? 0, text]));
          });
          r.on('error', reject);
          r.end();
        });
      expect(await get('preview.example')).toEqual([200, 'https://preview.example']);
      expect(await get('PREVIEW.example')).toEqual([200, 'https://preview.example']);
      expect(await get('main.example')).toEqual([200, 'https://main.example']);
      for (const host of ['unlisted.example', 'constructor', '__proto__', 'evil.example', 'preview.example.evil.example', 'preview.example@evil.example']) {
        const [status, text] = await get(host);
        if (status === 200) expect(text, host).toBe('https://main.example');
        else expect(text, host).not.toContain('evil');
      }
      expect((await get('unlisted.example'))[0]).toBe(200);
      expect((await get('evil.example'))[0]).not.toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('SECURITY-100 #38: Vary: Cookie on cacheable cookie-setting responses', () => {
  const CACHEABLE_COOKIE_ROUTE = `
export async function GET() {
  return new Response('hi', {
    headers: { 'content-type': 'text/plain', 'cache-control': 'public, max-age=60', 'set-cookie': 'theme=dark; Path=/' },
  });
}
`;
  const NO_STORE_COOKIE_ROUTE = `
export async function GET() {
  return new Response('hi', { headers: { 'content-type': 'text/plain', 'set-cookie': 'theme=dark; Path=/' } });
}
`;
  const req = (path: string) => ({
    url: new URL(`http://localhost:3000${path}`),
    method: 'GET',
    headers: { host: 'localhost:3000' },
    body: null,
  });
  const header = (h: Record<string, string>, name: string) =>
    Object.entries(h).find(([k]) => k.toLowerCase() === name)?.[1];

  it('an explicitly cacheable response that sets a cookie is not kept by any cache', async () => {
    const { handler } = createRequestHandler({ config: makeApp(CACHEABLE_COOKIE_ROUTE), isDev: false });
    const res = await handler(req('/r'));
    expect(res.status).toBe(200);
    expect(header(res.headers, 'cache-control')).toBe('private, no-store');
  });

  it('dynamic responses default to no-store', async () => {
    const { handler } = createRequestHandler({ config: makeApp(NO_STORE_COOKIE_ROUTE), isDev: false });
    const res = await handler(req('/r'));
    expect(res.status).toBe(200);
    expect(header(res.headers, 'cache-control')).toBe('no-store');
  });
});

describe('SECURITY-100 #53: client action fetches are same-origin only', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).window;
  });

  async function captureFetch(run: () => Promise<unknown>): Promise<{ url: string; init: RequestInit }> {
    const realFetch = globalThis.fetch;
    let captured: { url: string; init: RequestInit } | undefined;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      captured = { url, init };
      return new Response(JSON.stringify({ result: 1 }), { status: 200 });
    }) as typeof fetch;
    try {
      await run();
    } finally {
      globalThis.fetch = realFetch;
    }
    return captured!;
  }

  it('serverAction client proxy posts to the fixed relative endpoint with credentials: same-origin', async () => {
    (globalThis as Record<string, unknown>).window = {};
    const { serverAction } = await import('./actions');
    const act = serverAction(async (x: number) => x, { id: 'audit#f53-action' });
    const { url, init } = await captureFetch(() => act(1));
    expect(url).toBe('/__pledge__/action');
    expect(init.credentials).toBe('same-origin');
    expect(url).not.toContain('?');
  });

  it('createServerFn client stub posts with credentials: same-origin', async () => {
    const { createServerFn } = await import('./server-fn');
    const fn = createServerFn({ id: 'audit#f53-fn' }).handler(async () => 1);
    (globalThis as Record<string, unknown>).window = {};
    const { url, init } = await captureFetch(() => fn(undefined as never));
    expect(url).toBe('/__pledge__/action');
    expect(init.credentials).toBe('same-origin');
  });
});

describe('SECURITY-100 #81: edge platform headers are read by listed files only', () => {
  it('no server/ source consults cf-* or x-vercel-* request headers', () => {
    const offenders = sourceFiles(join(packagesDir, 'server', 'src')).filter((f) =>
      /['"`](cf-connecting-ip|cf-ipcountry|x-vercel-ip-country|x-vercel-forwarded-for)['"`]/i.test(
        readFileSync(f, 'utf-8'),
      ),
    );
    expect(offenders).toEqual([]);
  });

  // visitor-country.ts serves geoRestriction. On Node it gets the headers of a
  // trusted peer only: country-gate.test.ts.
  it('platform headers are read only by the edge adapters and geoRestriction', () => {
    const readers = allPackageSources()
      .filter((f) => /['"`](cf-connecting-ip|cf-ipcountry|x-vercel-ip-country)['"`]/i.test(readFileSync(f, 'utf-8')))
      .map((f) => f.slice(packagesDir.length).replace(/\\/g, '/'));
    expect(readers.sort()).toEqual(['adapters/src/cloudflare.ts', 'adapters/src/edge-security.ts', 'shared/src/visitor-country.ts']);
  });
});
