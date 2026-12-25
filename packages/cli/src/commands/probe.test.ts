import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PledgeConfig } from 'pledgestack-shared';
import { startNodeServer } from 'pledgestack-server';
import type { AccessEntry } from './access-inventory';
import { assertProbeTarget, noJsProblems, probeTargets, runNoJsCheck, runProbe } from './probe';
import { accessOpenApi, probeSarif } from './sarif';

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of servers.splice(0)) {
    s.closeAllConnections?.();
    await new Promise<void>((r) => s.close(() => r()));
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function entry(kind: AccessEntry['kind'], name: string, extra: Partial<AccessEntry> = {}): AccessEntry {
  return {
    kind, name, file: `app${name.replace(/^\w+ /, '')}/route.ts`, line: 1, write: !/^GET /.test(name) && kind === 'route',
    permissions: [], checkedPermissions: [], authenticated: false, signature: false, middleware: false, tenantScoped: false,
    delegatesTo: [], evidence: [], ...extra,
  };
}

async function listen(server: Server): Promise<URL> {
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
}

/** Everything wrong at once. */
function vulnerableApp(): Server {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const html = (body: string) => {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'session_id=abc; Path=/' });
      res.end(`<html><body>${body}</body></html>`);
    };
    if (url.pathname === '/account') return html('<h1>Your account</h1>');
    if (url.pathname === '/api/transfer') return res.end('{"done":true}');
    if (url.pathname === '/login' && url.searchParams.get('next')) {
      try {
        res.writeHead(302, { location: url.searchParams.get('next')! });
      } catch {
        // Node refuses a line break in a header (what the header-injection probe sends).
        res.writeHead(400);
      }
      return res.end();
    }
    if (url.pathname.startsWith('/files/')) {
      if (decodeURIComponent(url.pathname).includes('../')) return res.end('{"name":"app","dependencies":{}}');
      return html('<p>file</p>');
    }
    if (url.pathname === '/.env') return res.end('DATABASE_URL=postgres://x\n');
    if (url.pathname === '/search') return html(`<p>Results for ${url.searchParams.get('q') ?? ''}</p><a href="#">More</a><button>Filter</button>`);
    if (url.pathname === '/preview' && url.searchParams.get('url')) {
      await fetch(url.searchParams.get('url')!).catch(() => {});
      return html('<p>preview</p>');
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end(`Error: not found\n    at Object.<anonymous> (/srv/app/server.js:10:5)\n    at node_modules/router/index.js:1`);
  });
}

const VULNERABLE_ENTRIES = [
  entry('page', '/account', { authenticated: true }),
  entry('route', 'POST /api/transfer'),
  entry('page', '/login'),
  entry('page', '/files/[name]'),
  entry('page', '/search'),
  entry('page', '/preview'),
];

describe('pledge probe', () => {
  it('finds each class of problem on a vulnerable app, at the entry that has it', async () => {
    const target = await listen(vulnerableApp());
    const r = await runProbe(target, VULNERABLE_ENTRIES);
    const found = r.findings.filter((f) => f.level === 'error').map((f) => `${f.check} ${f.method} ${f.path}`);
    expect(found).toEqual(expect.arrayContaining([
      'auth GET /account',
      'csrf POST /api/transfer',
      'redirect GET /login',
      'traversal GET /.env',
      'traversal GET /files/x',
      'reflection GET /search',
      'ssrf GET /preview',
      expect.stringMatching(/^errors GET \/pledge-probe-missing-/),
    ]));
    expect(r.findings.find((f) => f.check === 'auth')).toMatchObject({ file: 'app/account/route.ts', line: 1 });
    const headers = r.findings.filter((f) => f.check === 'headers').map((f) => f.message);
    expect(headers).toEqual(expect.arrayContaining([expect.stringContaining('missing Content-Security-Policy'), 'cookie session_id is set without HttpOnly, SameSite']));
    expect(r.requests).toBeGreaterThan(20);

    const sarif = probeSarif(r, 'apps/shop/') as { runs: Array<{ results: Array<{ ruleId: string; locations?: Array<{ physicalLocation: { artifactLocation: { uri: string } } }> }> }> };
    const csrf = sarif.runs[0].results.find((x) => x.ruleId === 'PROBE_CSRF')!;
    expect(csrf.locations![0].physicalLocation.artifactLocation.uri).toBe('apps/shop/app/api/transfer/route.ts');
  });

  it('does not report a route that turned the CSRF check off itself', async () => {
    const target = await listen(vulnerableApp());
    const entries = VULNERABLE_ENTRIES.map((e) => (e.name === 'POST /api/transfer' ? { ...e, crossSite: true as const } : e));
    expect((await runProbe(target, entries, { only: ['csrf'] })).findings).toEqual([]);
  });

  it('only some checks with --only, and nothing but this machine without --remote', async () => {
    const target = await listen(vulnerableApp());
    const r = await runProbe(target, VULNERABLE_ENTRIES, { only: ['redirect'] });
    expect(new Set(r.findings.map((f) => f.check))).toEqual(new Set(['redirect']));
    expect(() => assertProbeTarget('https://shop.example', false)).toThrow(/--remote/);
    expect(assertProbeTarget('https://shop.example', true).host).toBe('shop.example');
    expect(assertProbeTarget('http://localhost:3000', false).port).toBe('3000');
    expect(() => assertProbeTarget('file:///etc/passwd', true)).toThrow(/http/);
  });

  it('finds no errors on a PledgeJS app', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = mkdtempSync(join(tmpdir(), 'pledge-probe-app-'));
    dirs.push(root);
    const routes: Record<string, string> = {
      'api/me/route': 'export function GET(req) { return req.headers.get("cookie")?.includes("session=") ? Response.json({ me: 1 }) : new Response("Unauthorized", { status: 401 }); }',
      'api/save/route': 'export async function POST() { return Response.json({ saved: true }); }',
      'api/files/[name]/route': 'export function GET(_req, { params }) { return new Response(String(params.name).replace(/[^\\w.-]/g, "")); }',
    };
    for (const [p, src] of Object.entries(routes)) {
      for (const f of [join(root, 'app', `${p}.ts`), join(root, '.pledge', 'server', `${p}.js`)]) {
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, src);
      }
    }
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
    const config = { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone', rateLimit: false } as unknown as PledgeConfig;
    const server = startNodeServer({ config, port: 0, hostname: '127.0.0.1' });
    servers.push(server);
    await new Promise<void>((r) => server.on('listening', () => r()));
    const target = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    const r = await runProbe(target, [
      entry('route', 'GET /api/me', { authenticated: true }),
      entry('route', 'POST /api/save'),
      entry('route', 'GET /api/files/[name]'),
    ]);
    expect(r.findings.filter((f) => f.level === 'error')).toEqual([]);
  });
});

describe('pledge qualify --no-js', () => {
  it('names what needs JavaScript', () => {
    expect(noJsProblems('<html><body><div id="root"></div><script src="/app.js"></script></body></html>')).toEqual(['the page is blank without JavaScript']);
    expect(noJsProblems(`<body><p>Hi</p>
      <form method="post"><button>Send</button></form>
      <form action="javascript:void(0)"></form>
      <a href="#">Open</a><a href="#top" id="x">Top</a>
      <button onclick="go()">Go</button>
      <pledge-sprout data-sprout="Chart" data-grow="visible"></pledge-sprout>
    </body>`)).toEqual([
      'a POST form has no action: without JavaScript it posts to the page itself',
      'a form submits to a javascript: URL',
      'a link to "#" does nothing without JavaScript',
      'a button outside any form does nothing without JavaScript',
      'sprout Chart renders nothing on the server',
    ]);
    expect(noJsProblems(`<body><h1>Orders</h1><form action="/__pledge__/action" method="post"><input name="q"><button>Search</button></form>
      <pledge-sprout data-sprout="Chart" data-grow="visible"><table><tr><td>42</td></tr></table></pledge-sprout></body>`)).toEqual([]);
  });

  it('fetches every page of a running app', async () => {
    const target = await listen(vulnerableApp());
    const r = await runNoJsCheck(target, VULNERABLE_ENTRIES);
    expect(r.findings.map((f) => `${f.path}: ${f.message}`)).toEqual([
      '/search: a link to "#" does nothing without JavaScript',
      '/search: a button outside any form does nothing without JavaScript',
    ]);
  });
});

describe('OpenAPI export', () => {
  it('lists every route and page with what it requires, and the actions', () => {
    const doc = accessOpenApi({
      schema: 'pledge-access/v1', app: 'shop',
      settings: { csrf: 'on', rateLimit: 'on', middleware: null },
      entries: [
        entry('route', 'GET /api/orders/[id]', { permissions: ['orders.read'], authenticated: true }),
        entry('route', 'POST /api/webhooks/stripe', { signature: true }),
        entry('page', '/docs/[...slug]', { publicReason: 'documentation' }),
        entry('action', 'orders.refund', { permissions: ['orders.refund'], authenticated: true, write: true }),
      ],
      permissions: [], roles: [], findings: [],
    }, 'https://shop.example') as { paths: Record<string, Record<string, { summary: string; security: unknown[]; parameters: Array<{ name: string }>; 'x-pledge'?: { permissions: string[] }; 'x-pledge-actions'?: unknown[] }>>; servers: unknown[] };
    expect(Object.keys(doc.paths)).toEqual(['/api/orders/{id}', '/api/webhooks/stripe', '/docs/{slug}', '/__pledge__/action']);
    const order = doc.paths['/api/orders/{id}'].get;
    expect(order).toMatchObject({ summary: 'Requires orders.read', security: [{ session: [] }], parameters: [{ name: 'id' }], 'x-pledge': { permissions: ['orders.read'] } });
    expect(doc.paths['/api/webhooks/stripe'].post.security).toEqual([{ signature: [] }]);
    expect(doc.paths['/docs/{slug}'].get).toMatchObject({ summary: 'Public on purpose: documentation', security: [] });
    expect(doc.paths['/__pledge__/action'].post['x-pledge-actions']).toEqual([expect.objectContaining({ name: 'orders.refund', permissions: ['orders.refund'] })]);
    expect(doc.servers).toEqual([{ url: 'https://shop.example' }]);
  });
});

it('probes only routes and pages, once per method and path', () => {
  expect(probeTargets([entry('route', 'GET /a/[id]'), entry('route', 'GET /a/[slug]'), entry('action', 'x'), entry('page', '/')]).map((t) => `${t.method} ${t.path}`)).toEqual(['GET /a/x', 'GET /']);
});
