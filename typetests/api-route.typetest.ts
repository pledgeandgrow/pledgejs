/** Typed API routes and client (ROADMAP-2 goal 135): wrong body shapes do not compile. */
import { apiManifest, apiRoute, createApiClient, defineSchema, defineSearchParams, f, sp } from '@pledgestack/kit';

const Order = defineSchema('orders', {
  id: f.id(),
  customer: f.string(),
  total: f.money('EUR'),
  lines: f.array(f.object({ sku: f.string(), qty: f.int() })),
  note: f.string().optional(),
});

export const api = {
  createOrder: apiRoute({ method: 'POST', path: '/api/orders', body: Order, output: Order }, ({ body }) => {
    // Handler input is the parsed, typed body.
    const qty: number = body.lines[0].qty;
    void qty;
    return { id: 'o1', ...body };
  }),
  getOrder: apiRoute({ method: 'GET', path: '/api/orders/:id', output: Order }, ({ params }) => {
    const id: string = params.id;
    // @ts-expect-error -- the route has no :slug param
    void params.slug;
    return { id, customer: 'x', total: null as never, lines: [] };
  }),
  search: apiRoute({ method: 'GET', path: '/api/search', query: defineSearchParams({ q: sp.string(), page: sp.int().default(1) }), output: f.array(f.string()) }, ({ query }) => [query.q]),
};

const client = createApiClient<typeof api>(apiManifest(api));

export async function calls() {
  const created = await client.createOrder({ body: { customer: 'Acme', total: '12.50', lines: [{ sku: 'A-1', qty: 1 }] } });
  const total: string = created.total; // money is a decimal string on the wire
  const lines: Array<{ sku: string; qty: number }> = created.lines;
  void total; void lines;
  await client.getOrder({ params: { id: created.id } });
  const hits: string[] = await client.search({ query: { q: 'acme' } });
  void hits;

  // @ts-expect-error -- body is missing the required `lines`
  await client.createOrder({ body: { customer: 'Acme', total: '1' } });
  // @ts-expect-error -- qty must be a number
  await client.createOrder({ body: { customer: 'Acme', total: '1', lines: [{ sku: 'A-1', qty: '1' }] } });
  // @ts-expect-error -- unknown field in the body
  await client.createOrder({ body: { customer: 'Acme', total: '1', lines: [], discount: 5 } });
  // @ts-expect-error -- the path param is required
  await client.getOrder({});
  // @ts-expect-error -- no such query param
  await client.search({ query: { limit: 10 } });
  // @ts-expect-error -- no such route
  await client.deleteOrder({});
  // @ts-expect-error -- output is typed: total is a string, not Money
  const n: number = created.total;
  void n;
}
