/**
 * `defineApiRoute` (pledgestack-api) returns a handler that takes a
 * PledgeRequest and returns a PledgeResponse. The API route dispatcher used to
 * call every route export with a Web Request and read the result as a Web
 * Response, so a route exported the documented way crashed. Exports marked
 * with PLEDGE_API_ROUTE are now dispatched with the framework request.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { createRequestHandler } from './handler';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeApp(routeJs: string): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-apiroute-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  mkdirSync(join(root, 'app', 'items', '[id]'), { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(root, 'app', 'items', '[id]', 'route.ts'), routeJs);
  mkdirSync(join(root, '.pledge', 'server', 'items', '[id]'), { recursive: true });
  writeFileSync(join(root, '.pledge', 'server', 'items', '[id]', 'route.js'), routeJs);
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

// What defineApiRoute produces, written as plain JS so the fixture app does
// not need pledgestack-api installed: a PledgeRequest → PledgeResponse
// function carrying the shared marker.
const MARKED_ROUTE = `
const mark = (fn) => Object.defineProperty(fn, Symbol.for('pledgestack.apiRoute'), { value: true });
export const POST = mark(async (req) => ({
  status: 201,
  headers: { 'Content-Type': 'application/json' },
  cookies: ['a=1; Path=/', 'b=2; Path=/'],
  body: JSON.stringify({
    id: req.params.id,
    page: req.query.page,
    name: req.body && req.body.name,
    polluted: Object.prototype.hasOwnProperty.call(req.body ?? {}, '__proto__'),
    hasIp: typeof req.ip === 'string',
  }),
}));
export const DELETE = mark(() => ({ status: 204, headers: {}, body: 'ignored' }));
`;

const UNMARKED_PLAIN_OBJECT_ROUTE = `
export async function GET() {
  return { status: 200, headers: {}, body: 'not a Response' };
}
`;

// Route bodies stay streams (only HTML is buffered for CSP hashing).
const text = async (body: unknown) =>
  typeof body === 'string' ? body : new Response(body as ReadableStream).text();

const req = (method: string, path: string, body: string | null = null, contentType = 'application/json') => ({
  url: new URL(`http://localhost:3000${path}`),
  method,
  headers: { host: 'localhost:3000', 'content-type': contentType },
  body,
});

describe('API route dispatch of defineApiRoute handlers', () => {
  it('passes the PledgeRequest (params, query, parsed body) and converts the PledgeResponse', async () => {
    const { handler } = createRequestHandler({ config: makeApp(MARKED_ROUTE), isDev: false });
    const res = await handler(req('POST', '/items/42?page=3', '{"name":"lamp","__proto__":{"x":1}}'));
    expect(res.status).toBe(201);
    expect(JSON.parse(await text(res.body))).toEqual({ id: '42', page: '3', name: 'lamp', polluted: false, hasIp: true });
    expect(res.cookies).toEqual(['a=1; Path=/', 'b=2; Path=/']);
  });

  it('parses urlencoded bodies', async () => {
    const { handler } = createRequestHandler({ config: makeApp(MARKED_ROUTE), isDev: false });
    const res = await handler(req('POST', '/items/7', 'name=desk', 'application/x-www-form-urlencoded'));
    expect(JSON.parse(await text(res.body)).name).toBe('desk');
  });

  it('answers 400 for a malformed JSON body without echoing it', async () => {
    const { handler } = createRequestHandler({ config: makeApp(MARKED_ROUTE), isDev: false });
    const res = await handler(req('POST', '/items/1', '{"name": <script>'));
    expect(res.status).toBe(400);
    expect(await text(res.body)).not.toContain('<script>');
  });

  it('drops the body of a null-body status', async () => {
    const { handler } = createRequestHandler({ config: makeApp(MARKED_ROUTE), isDev: false });
    const res = await handler(req('DELETE', '/items/1'));
    expect(res.status).toBe(204);
    expect(res.body ?? null).toBeNull();
  });

  it('an unmarked export that returns a plain object fails with a 500, not a crash', async () => {
    const { handler } = createRequestHandler({ config: makeApp(UNMARKED_PLAIN_OBJECT_ROUTE), isDev: false });
    const res = await handler(req('GET', '/items/1'));
    expect(res.status).toBe(500);
  });
});
