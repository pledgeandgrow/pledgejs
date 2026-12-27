/**
 * ROADMAP goal 63: forms work without JavaScript. A plain urlencoded POST —
 * what a browser sends with JS off — reaches a server action through the
 * action endpoint (and a kit `action()` through an API route), is CSRF
 * checked with a double-submit token, and answers Post/Redirect/Get (303)
 * or 403.
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ACTION_ENDPOINT, unmaskCsrfToken, type PledgeConfig } from 'pledgestack-shared';
import { action as kitAction, formResponse, defineSchema, f } from '@pledgestack/kit';
import { createRequestHandler } from './handler';
import { startNodeServer } from './node';
import { serverAction, actionForm } from './actions';

const TOKEN = 'a'.repeat(64);
let dirs: string[] = [];
const received: Array<Record<string, string>> = [];

const addTodo = serverAction(async (data: FormData) => {
  received.push(Object.fromEntries([...data.entries()].map(([k, v]) => [k, String(v)])));
  return { ok: true };
}, { id: 'goal63/actions#addTodo' });

// Kit route: the API route delegates to a kit action() (bridged through a
// global because the route module is loaded from a temp app directory).
const Todo = defineSchema('todos', { id: f.id(), title: f.string({ max: 100 }) });
const kitAdd = kitAction({ name: 'todos.add', input: Todo, audit: false }, async (input) => {
  received.push({ kit: String(input.title) });
  return { id: 't1' };
});
(globalThis as Record<string, unknown>).__goal63KitPost = async (request: Request) =>
  formResponse(await kitAdd.handleRequest(request), request, { redirectTo: '/todos' })
  ?? new Response('Invalid CSRF token or input', { status: 403 });

const KIT_ROUTE = `export async function POST(req) { return globalThis.__goal63KitPost(req); }`;

beforeEach(() => {
  received.length = 0;
});
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function makeApp(): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-forms-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  mkdirSync(join(root, 'app', 'todos', 'new'), { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(root, 'app', 'todos', 'new', 'route.ts'), KIT_ROUTE);
  mkdirSync(join(root, '.pledge', 'server', 'todos', 'new'), { recursive: true });
  writeFileSync(join(root, '.pledge', 'server', 'todos', 'new', 'route.js'), KIT_ROUTE);
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
    rsc: false, tailwind: false, output: 'standalone', rateLimit: false,
  } as unknown as PledgeConfig;
}

function formPost(path: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
  return {
    url: new URL(`http://localhost:3000${path}`),
    method: 'POST',
    headers: {
      host: 'localhost:3000',
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'http://localhost:3000',
      'sec-fetch-site': 'same-origin',
      ...headers,
    },
    body: Buffer.from(new URLSearchParams(fields).toString()),
  };
}

describe('goal 63: server actions degrade to a plain POST', () => {
  it('actionForm() renders the endpoint, method and hidden fields', () => {
    const f = actionForm(addTodo, { csrfToken: TOKEN, redirectTo: '/todos' });
    const id = (addTodo as unknown as { __pledgeActionId: string }).__pledgeActionId;
    // The CSRF token is rendered masked (BREACH); it unmasks to the cookie value.
    expect(f.fields._csrf).toMatch(/^m1\./);
    expect(unmaskCsrfToken(f.fields._csrf)).toBe(TOKEN);
    expect(f).toEqual({
      action: ACTION_ENDPOINT,
      method: 'post',
      fields: { $pledge_action: id, _csrf: f.fields._csrf, $pledge_redirect: '/todos' },
      decoy: 'pledge_contact_url',
    });
    expect(() => actionForm(addTodo, { csrfToken: TOKEN, redirectTo: 'https://evil.example/' })).toThrow(/same-origin/);
  });

  it('urlencoded post with a valid CSRF token → action runs → 303 (PRG)', async () => {
    const { handler } = createRequestHandler({ config: makeApp(), isDev: false });
    const f = actionForm(addTodo, { csrfToken: TOKEN, redirectTo: '/todos?added=1' });
    const res = await handler(formPost(ACTION_ENDPOINT, { ...f.fields, title: 'Buy milk' }, { cookie: `__pledge_csrf=${TOKEN}` }));
    expect(res.status).toBe(303);
    expect(res.headers.Location).toBe('/todos?added=1');
    expect(received).toEqual([{ title: 'Buy milk' }]);
  });

  it('without a redirect field, PRG goes back to the same-origin page that posted', async () => {
    const { handler } = createRequestHandler({ config: makeApp(), isDev: false });
    const f = actionForm(addTodo, { csrfToken: TOKEN });
    const back = await handler(formPost(ACTION_ENDPOINT, { ...f.fields, title: 'x' }, { cookie: `__pledge_csrf=${TOKEN}`, referer: 'http://localhost:3000/todos' }));
    expect(back.headers.Location).toBe('/todos');
    const offsite = await handler(formPost(ACTION_ENDPOINT, { ...f.fields, $pledge_redirect: '//evil.example/x', title: 'x' }, { cookie: `__pledge_csrf=${TOKEN}`, referer: 'https://evil.example/' }));
    expect(offsite.status).toBe(303);
    expect(offsite.headers.Location).toBe('/');
  });

  it('a `..` in the redirect query is data, not traversal — still 303 (only the path is checked)', async () => {
    const { handler } = createRequestHandler({ config: makeApp(), isDev: false });
    const f = actionForm(addTodo, { csrfToken: TOKEN });
    const res = await handler(formPost(ACTION_ENDPOINT, { ...f.fields, $pledge_redirect: '/todos?next=../x', title: 'x' }, { cookie: `__pledge_csrf=${TOKEN}` }));
    expect(res.status).toBe(303);
    expect(res.headers.Location).toBe('/todos?next=../x');
    const back = await handler(formPost(ACTION_ENDPOINT, { ...f.fields, title: 'x' }, { cookie: `__pledge_csrf=${TOKEN}`, referer: 'http://localhost:3000/a/b?from=../c' }));
    expect(back.headers.Location).toBe('/a/b?from=../c');
  });

  it('missing, wrong or cookieless CSRF token → 403 and the action never runs', async () => {
    const { handler } = createRequestHandler({ config: makeApp(), isDev: false });
    const id = { $pledge_action: (addTodo as unknown as { __pledgeActionId: string }).__pledgeActionId, title: 'x' };
    for (const [fields, cookie] of [
      [id, `__pledge_csrf=${TOKEN}`],
      [{ ...id, _csrf: 'b'.repeat(64) }, `__pledge_csrf=${TOKEN}`],
      [{ ...id, _csrf: TOKEN }, undefined],
    ] as const) {
      const res = await handler(formPost(ACTION_ENDPOINT, fields, cookie ? { cookie } : {}));
      expect(res.status).toBe(403);
      expect(String(res.body)).not.toContain('Buy');
    }
    expect(received).toEqual([]);
  });

  it('a cross-site form post is refused even with a matching token pair', async () => {
    const { handler } = createRequestHandler({ config: makeApp(), isDev: false });
    const f = actionForm(addTodo, { csrfToken: TOKEN });
    const res = await handler(formPost(ACTION_ENDPOINT, { ...f.fields, title: 'x' }, {
      cookie: `__pledge_csrf=${TOKEN}`, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site',
    }));
    expect(res.status).toBe(403);
    expect(received).toEqual([]);
  });

  it('a post from a sibling subdomain (Sec-Fetch-Site: same-site) is refused', async () => {
    // same-site covers every subdomain of the site, including ones serving
    // user content or taken over; only same-origin counts.
    const { handler } = createRequestHandler({ config: makeApp(), isDev: false });
    const f = actionForm(addTodo, { csrfToken: TOKEN });
    const res = await handler(formPost(ACTION_ENDPOINT, { ...f.fields, title: 'x' }, {
      cookie: `__pledge_csrf=${TOKEN}`, origin: 'http://uploads.localhost:3000', 'sec-fetch-site': 'same-site',
    }));
    expect(res.status).toBe(403);
    expect(received).toEqual([]);
  });

  it('end to end through the Node server (real socket, urlencoded body)', async () => {
    const server: Server = startNodeServer({ config: makeApp(), port: 0, hostname: '127.0.0.1' });
    const port = await new Promise<number>((resolve) => server.on('listening', () => resolve((server.address() as AddressInfo).port)));
    const post = (body: string, cookie?: string) => new Promise<{ status: number; location?: string }>((resolve, reject) => {
      const r = httpRequest({
        host: '127.0.0.1', port, path: ACTION_ENDPOINT, method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: `http://127.0.0.1:${port}`,
          'sec-fetch-site': 'same-origin',
          ...(cookie ? { cookie } : {}),
        },
      }, (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0, location: res.headers.location });
      });
      r.on('error', reject);
      r.end(body);
    });
    try {
      const f = actionForm(addTodo, { csrfToken: TOKEN, redirectTo: '/todos' });
      const ok = await post(new URLSearchParams({ ...f.fields, title: 'via socket' }).toString(), `__pledge_csrf=${TOKEN}`);
      expect(ok).toEqual({ status: 303, location: '/todos' });
      const denied = await post(new URLSearchParams({ $pledge_action: f.fields.$pledge_action, title: 'nope' }).toString());
      expect(denied.status).toBe(403);
      expect(received).toEqual([{ title: 'via socket' }]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('goal 63: the kit <Form> post (action() behind an API route) works without JS', () => {
  // Markup side (method=post, hidden _csrf/_submission): packages/kit/src/form-nojs.test.tsx
  it('urlencoded post to the API route → 303 with token, 403 without', async () => {
    const { handler } = createRequestHandler({ config: makeApp(), isDev: false });
    const ok = await handler(formPost('/todos/new', { _csrf: TOKEN, _submission: 'n'.repeat(32), title: 'Kit todo' }, { cookie: `__pledge_csrf=${TOKEN}` }));
    expect(ok.status).toBe(303);
    expect(ok.headers.location ?? ok.headers.Location).toBe('/todos');
    const denied = await handler(formPost('/todos/new', { title: 'Nope' }, { cookie: `__pledge_csrf=${TOKEN}` }));
    expect(denied.status).toBe(403);
    expect(received).toEqual([{ kit: 'Kit todo' }]);
  });
});

describe('goal 63: first visit — the page that sets the CSRF cookie issues a matching action token', () => {
  const PAGE = `export async function GET() {
  const h = new Headers({ 'content-type': 'text/html' });
  h.append('set-cookie', '__pledge_csrf=${TOKEN}; Path=/; SameSite=Lax; HttpOnly');
  return new Response('<!doctype html><form method="post" action="/__pledge__/action"></form>', { headers: h });
}`;

  it('GET (no cookies yet) → POST with the cookies it set → 303', async () => {
    process.env.PLEDGE_SECRET = 'goal63-first-visit-secret-0123456789abcdef';
    try {
      const config = makeApp();
      mkdirSync(join(config.rootDir, 'app', 'form'), { recursive: true });
      writeFileSync(join(config.rootDir, 'app', 'form', 'route.ts'), PAGE);
      mkdirSync(join(config.rootDir, '.pledge', 'server', 'form'), { recursive: true });
      writeFileSync(join(config.rootDir, '.pledge', 'server', 'form', 'route.js'), PAGE);
      const { handler } = createRequestHandler({ config, isDev: false });
      const page = await handler({ url: new URL('http://localhost:3000/form'), method: 'GET', headers: { host: 'localhost:3000' }, body: null });
      const jar = (page.cookies ?? []).map((c) => c.split(';')[0]).join('; ');
      expect(jar).toContain('pledge_at=');
      expect(jar).toContain('__pledge_csrf=');
      const f = actionForm(addTodo, { csrfToken: TOKEN, redirectTo: '/todos' });
      const res = await handler(formPost(ACTION_ENDPOINT, { ...f.fields, title: 'first visit' }, { cookie: jar }));
      expect(res.status).toBe(303);
      expect(received).toEqual([{ title: 'first visit' }]);
    } finally {
      delete process.env.PLEDGE_SECRET;
    }
  });
});

