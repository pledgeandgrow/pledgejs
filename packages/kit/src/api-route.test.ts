import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { apiManifest, apiRoute, createApiClient, openApiDocument, ApiError } from './api-route';
import { defineSchema, f } from './schema';
import { defineSearchParams, sp } from './search-params';

/** ROADMAP-2 goals 135 (typed API routes + client) and 136 (OpenAPI from the same schemas). */
const Order = defineSchema('orders', {
  id: f.id(),
  customer: f.string({ min: 2, max: 80 }),
  email: f.email().optional(),
  total: f.money('EUR'),
  status: f.enum(['open', 'paid'] as const).default('open'),
  lines: f.array(f.object({ sku: f.string({ pattern: /^[A-Z]{3}-\d+$/ }), qty: f.int({ min: 1 }) }), { min: 1 }),
  placed: f.date().optional(),
});
const ListQuery = defineSearchParams({
  page: sp.int({ min: 1 }).default(1),
  status: sp.enum(['open', 'paid'] as const).optional(),
  tag: sp.array(sp.string({ max: 20 })),
});

const db = new Map<string, Record<string, unknown>>();
let n = 0;
export const api = {
  listOrders: apiRoute({ method: 'GET', path: '/api/orders', query: ListQuery, output: f.array(f.object(Order.fields)), summary: 'List orders' }, ({ query }) =>
    [...db.values()].filter((o) => !query.status || o.status === query.status).slice((query.page - 1) * 10, query.page * 10) as never),
  createOrder: apiRoute({ method: 'POST', path: '/api/orders', body: Order, output: Order, tags: ['orders'] }, ({ body }) => {
    const row = { id: `o${++n}`, ...body, placed: new Date('2026-12-12T10:00:00Z') };
    db.set(row.id, row);
    return row;
  }),
  getOrder: apiRoute({ method: 'GET', path: '/api/orders/:id', output: Order }, ({ params }) => {
    const o = db.get(params.id);
    if (!o) throw new Error('not found');
    return o as never;
  }),
  deleteOrder: apiRoute({ method: 'DELETE', path: '/api/orders/:id', output: 'empty' }, ({ params }) => {
    db.delete(params.id);
    return null;
  }),
};

/** In-process server: dispatches by method + path like the file router would. */
const server = (async (input: string, init: RequestInit = {}) => {
  const req = new Request(`http://localhost${input}`, init);
  const url = new URL(req.url);
  for (const r of Object.values(api)) {
    const re = new RegExp(`^${r.def.path.replace(/:[A-Za-z0-9_]+/g, '[^/]+')}$`);
    if (re.test(url.pathname) && r.def.method === req.method) return r.handle(req);
  }
  return new Response('not found', { status: 404 });
}) as typeof fetch;

const client = createApiClient<typeof api>(apiManifest(api), { fetch: server });
const validOrder = { customer: 'Acme', total: '12.50', lines: [{ sku: 'ABC-1', qty: 2 }] };

describe('typed API routes and client (goal 135)', () => {
  it('validates bodies (422 with field paths), queries (400) and methods (405)', async () => {
    const bad = await api.createOrder.handle(new Request('http://localhost/api/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ customer: 'A', total: 1.5, lines: [{ sku: 'x', qty: 0 }] }) }));
    expect(bad.status).toBe(422);
    expect((await bad.json()).errors).toMatchObject({ customer: 'Must be at least 2 characters', 'lines.0.sku': 'Invalid format', 'lines.0.qty': 'Must be at least 1' });
    expect((await api.createOrder.handle(new Request('http://localhost/api/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' }))).status).toBe(400);
    expect((await api.createOrder.handle(new Request('http://localhost/api/orders', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }))).status).toBe(415);
    expect((await api.listOrders.handle(new Request('http://localhost/api/orders?page=0'))).status).toBe(400);
    expect((await api.listOrders.handle(new Request('http://localhost/api/orders', { method: 'POST' }))).status).toBe(405);
  });

  it('the client round-trips typed calls; money and dates arrive as strings', async () => {
    const created = await client.createOrder({ body: validOrder });
    expect(created).toMatchObject({ id: 'o1', customer: 'Acme', total: '12.50', status: 'open', placed: '2026-12-12T10:00:00.000Z' });
    const got = await client.getOrder({ params: { id: created.id } });
    expect(got.total).toBe('12.50');
    const list = await client.listOrders({ query: { status: 'open' } });
    expect(list.map((o) => o.id)).toEqual(['o1']);
    await expect(client.createOrder({ body: { ...validOrder, customer: '' } })).rejects.toBeInstanceOf(ApiError);
    expect(await client.deleteOrder({ params: { id: 'o1' } })).toBeNull();
  });
});

describe('OpenAPI from route schemas (goal 136)', () => {
  const doc = openApiDocument(api, { title: 'Orders', version: '1.0.0' }) as {
    openapi: string; info: unknown; paths: Record<string, Record<string, {
      operationId: string; parameters?: Array<{ name: string; in: string; required: boolean; schema: object }>;
      requestBody?: { content: { 'application/json': { schema: object } } };
      responses: Record<string, { content?: { 'application/json': { schema: object } } }>;
    }>>;
  };
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats(ajv);

  it('is a well-formed OpenAPI 3.1 document whose schemas are valid JSON Schema 2020-12', () => {
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info).toEqual({ title: 'Orders', version: '1.0.0' });
    expect(Object.keys(doc.paths).sort()).toEqual(['/api/orders', '/api/orders/{id}']);
    const ops = Object.values(doc.paths).flatMap((p) => Object.values(p));
    expect(new Set(ops.map((o) => o.operationId)).size).toBe(4);
    for (const [path, item] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(item)) {
        expect(['get', 'post', 'put', 'patch', 'delete']).toContain(method);
        expect(Object.keys(op.responses).length).toBeGreaterThan(0);
        // Every {param} in the path is declared as a required path parameter.
        for (const m of path.matchAll(/\{(\w+)\}/g)) expect(op.parameters).toContainEqual(expect.objectContaining({ name: m[1], in: 'path', required: true }));
        for (const p of op.parameters ?? []) expect(() => ajv.compile(p.schema)).not.toThrow();
        if (op.requestBody) expect(() => ajv.compile(op.requestBody!.content['application/json'].schema)).not.toThrow();
        for (const r of Object.values(op.responses)) if (r.content) expect(() => ajv.compile(r.content['application/json'].schema)).not.toThrow();
      }
    }
  });

  it('matches the handlers: what the spec accepts the handler accepts, and responses validate', async () => {
    const post = doc.paths['/api/orders'].post;
    const reqSchema = ajv.compile(post.requestBody!.content['application/json'].schema);
    const resSchema = ajv.compile(post.responses['201'].content!['application/json'].schema);
    const err = ajv.compile(post.responses['422'].content!['application/json'].schema);
    const samples: Array<[unknown, boolean]> = [
      [validOrder, true],
      [{ ...validOrder, email: 'a@b.co', status: 'paid' }, true],
      [{ ...validOrder, customer: 'A' }, false],
      [{ ...validOrder, total: 'ten' }, false],
      [{ ...validOrder, lines: [] }, false],
      [{ ...validOrder, lines: [{ sku: 'abc', qty: 1 }] }, false],
      [{ ...validOrder, status: 'void' }, false],
      [{ customer: 'Acme' }, false],
    ];
    for (const [body, ok] of samples) {
      expect(reqSchema(body)).toBe(ok);
      const res = await server('/api/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect(res.status).toBe(ok ? 201 : 422);
      const out = await res.json();
      if (ok) expect(resSchema(out), JSON.stringify(resSchema.errors)).toBe(true);
      else expect(err(out)).toBe(true);
    }
    const list = ajv.compile(doc.paths['/api/orders'].get.responses['200'].content!['application/json'].schema);
    expect(list(await (await server('/api/orders?status=paid')).json())).toBe(true);
    const params = doc.paths['/api/orders'].get.parameters!;
    expect(params.map((p) => p.name)).toEqual(['page', 'status', 'tag']);
    expect(params.find((p) => p.name === 'status')!.schema).toEqual({ type: 'string', enum: ['open', 'paid'] });
    expect(doc.paths['/api/orders/{id}'].delete.responses['204']).toEqual({ description: 'No content' });
  });

});
