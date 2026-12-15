# Data: queries that know what they read

Most cache bugs come from two lists kept by hand: the keys a query is
stored under, and the keys a mutation must invalidate. PledgeStack keeps
neither. The server already knows which tables and rows a query read and
which ones an action wrote, so it reports them, and the client cache
refetches the overlap.

Every `ts` block on this page is compiled by
`scripts/check-docs-examples.mjs`; the first one is also run.

## 1. The whole loop

```ts
import {
  action, createQueryClient, createRepository, defineQuery, defineSchema, f,
  fetchServerQuery, openSqlite, queryRef, tenantScope,
} from '@pledgestack/kit';

const Order = defineSchema('orders', { id: f.id(), title: f.string() }, { tenantColumn: 'tenant_id' });
const db = await openSqlite(':memory:');
await db.exec(Order.createTableSql('sqlite'));
const orders = createRepository(db, Order);
const ctx = { tenant: tenantScope('acme') };

// Server: a read and a write. No keys, no tags, no invalidation list.
const listOrders = defineQuery({ name: 'orders.list' }, (_input, c) => orders.list(c.tenant!));
const getOrder = defineQuery({ name: 'orders.get', input: defineSchema('order_id', { id: f.string() }) },
  (input, c) => orders.get(c.tenant!, input.id));
const renameOrder = action({ name: 'orders.rename', input: defineSchema('rename', { id: f.string(), title: f.string() }) },
  (input, c) => orders.update(c.tenant!, input.id, { title: input.title }));

const a = await orders.create(ctx.tenant, { title: 'First' });
const b = await orders.create(ctx.tenant, { title: 'Second' });

// What each one reports:
console.log((await listOrders.run(undefined, ctx)).ok && 'list read: orders');
const one = await getOrder.run({ id: a.id }, ctx);
if (one.ok) console.log('get read:', one.tags);           // [ 'orders:<a>' ]
const renamed = await renameOrder.run({ id: a.id, title: 'Renamed' }, ctx);
if (renamed.ok) console.log('rename wrote:', renamed.revalidate); // [ 'orders', 'orders:<a>' ]

// Client: the cache stores the tags with the data.
const cache = createQueryClient();
const fetchImpl = ((url: string) => {
  const req = new Request(new URL(url, 'http://localhost'));
  return (url.startsWith('/api/orders') ? listOrders : getOrder).handleRequest(req, ctx);
}) as unknown as typeof fetch;
const list = queryRef<typeof listOrders>('orders.list', '/api/orders', { staleTime: 60_000 });
const detail = queryRef<typeof getOrder>('orders.get', '/api/order', { staleTime: 60_000 });
await fetchServerQuery(cache, list, undefined, { fetch: fetchImpl });
await fetchServerQuery(cache, detail, { id: a.id }, { fetch: fetchImpl });
await fetchServerQuery(cache, detail, { id: b.id }, { fetch: fetchImpl });

// Renaming order A makes the list and A's detail stale. B's detail is untouched.
console.log('stale after rename:', cache.applyActionResult(renamed)); // 2
```

The rules:

| Server code | Reports |
| --- | --- |
| `repo.list(...)` | read of `orders` |
| `repo.get(scope, id)` | read of `orders:<id>` |
| `repo.create / update / remove` | write of `orders` and `orders:<id>` |
| raw `sql` through `trackedDatabase(db)` | read of `orders`, or write of `orders` and `orders:*` |

A write to one row refetches every list of that table and that row's
detail view. A raw-SQL write refetches everything read from the table,
because the rows it touched are not known.

## 2. In a page

<!-- docs-example: compile-only — a route module and a component, served by the framework -->
```tsx
// app/api/orders/route.ts
import { defineQuery } from '@pledgestack/kit';
import { queryRef, useServerQuery, Form } from '@pledgestack/kit/react';

export const listOrders = defineQuery({ name: 'orders.list', staleTime: 30_000 }, async () => [{ id: '1', title: 'First' }]);
export const GET = (req: Request) => listOrders.handleRequest(req, {});

// app/orders/orders.tsx — imports only the *type* of the server query.
const orders = queryRef<typeof listOrders>('orders.list', '/api/orders');

export function Orders() {
  const { data, isLoading, isFetching } = useServerQuery(orders, undefined);
  if (isLoading) return <p>Loading…</p>;
  return <ul aria-busy={isFetching}>{data?.map((o) => <li key={o.id}>{o.title}</li>)}</ul>;
}

// Any <Form> whose action writes `orders` refetches <Orders /> when it succeeds.
export function Rename({ csrfToken }: { csrfToken: string }) {
  return <Form action="/orders/rename" csrfToken={csrfToken}><input name="title" /></Form>;
}
```

To avoid a fetch on first paint, run the query during the render and pass
the result down: `useServerQuery(orders, undefined, { initial: await listOrders.run(undefined, ctx) })`.

## 3. Data the tracker cannot see

- **Raw SQL:** wrap the database once, `const db = trackedDatabase(await openPostgres(url))`.
  Tables are read from the statement text (`FROM`, `JOIN`, `INSERT INTO`,
  `UPDATE`, `DELETE FROM`). Views, functions and triggers are not followed.
- **Another service or a file:** call `recordRead('rates')` in the query and
  `recordWrite('rates')` in the action, or declare `tags: ['rates']` on the
  query and `revalidate: ['rates']` on the action.
- **A declared tag is exact.** `revalidate: ['orders']` reaches lists, not
  detail views; use `'orders:*'` to reach both.

## 4. The cache knows who is looking

Two things a client-side cache library cannot do, because it does not know
your users.

**Fields a viewer may not read never reach their browser.** Mark the field,
name the row schema as the query's `output`, and the server removes the
field before it answers:

```ts
import { createRepository, definePermissions, defineQuery, defineSchema, f, openSqlite, tenantScope } from '@pledgestack/kit';

const Order = defineSchema('orders', {
  id: f.id(),
  title: f.string(),
  cost: f.number().readable('orders.cost'),
}, { tenantColumn: 'tenant_id' });
const permissions = definePermissions({ roles: { manager: ['orders.read', 'orders.cost'], viewer: ['orders.read'] } });

const db = await openSqlite(':memory:');
await db.exec(Order.createTableSql('sqlite'));
const orders = createRepository(db, Order);
const tenant = tenantScope('acme');
await orders.create(tenant, { title: 'First', cost: 40 });

const listOrders = defineQuery(
  { name: 'orders.list', output: Order, permission: 'orders.read', permissions },
  (_input, ctx) => orders.list(ctx.tenant!),
);

const forManager = await listOrders.run(undefined, { user: { id: 'u1', role: 'manager' }, tenant });
const forViewer = await listOrders.run(undefined, { user: { id: 'u2', role: 'viewer' }, tenant });
if (forManager.ok) console.log(Object.keys(forManager.data.rows[0])); // [ 'id', 'title', 'cost' ]
if (forViewer.ok) console.log(Object.keys(forViewer.data.rows[0]));   // [ 'id', 'title' ]
if (forManager.ok && forViewer.ok) console.log(forManager.scope !== forViewer.scope); // true
```

`output` understands one row, an array of rows and a `{ rows }` page. For
any other shape, call `readableRow(schema, row, ctx, permissions)` yourself.

**The cache holds one viewer's data at a time.** Every answer carries a
`scope`: an opaque id of the user, tenant and roles. When an answer arrives
with a different scope (sign-out, another account, a tenant switch, a role
change), the cache drops everything first, mounted queries show their
loading state and refetch, and answers still in flight for the previous
viewer are discarded. A `401` does the same. There is nothing to call on
sign-out.

## 5. Live: other people's writes

Add `live` to an action and its writes are announced to the other users of
the tenant, whose caches refetch what they have on screen.

<!-- docs-example: compile-only — server and client modules, served by the framework -->
```tsx
// server/live.ts
import { action, createRealtime, definePermissions, defineSchema, f, liveChannels, liveQueries, type RealtimeIdentity } from '@pledgestack/kit';
import { connectRealtime } from '@pledgestack/kit';
import { useLiveQueries } from '@pledgestack/kit/react';

declare function sessionFrom(headers: Record<string, string>): RealtimeIdentity | null;
const permissions = definePermissions({ roles: { clerk: ['orders.read'] } });

export const realtime = createRealtime({
  authenticate: (req) => sessionFrom(req.headers),
  permissions,
  // One channel per table, guarded by the permission that lets a user read it.
  channels: liveChannels({ orders: 'orders.read' }),
});
export const live = liveQueries(realtime);
// app/ws/live/route.ts:  export default realtime.route;

export const renameOrder = action(
  { name: 'orders.rename', input: defineSchema('rename', { id: f.string(), title: f.string() }), live },
  async (input) => input,
);

// client, once near the root
const conn = typeof window === 'undefined' ? null : connectRealtime('/ws/live');
export function Live() {
  useLiveQueries(conn);
  return null;
}
```

- Only tags travel (`orders`, `orders:<id>`), never row data. The browser
  refetches through the query, so its permission check and field removal
  apply again.
- A subscription is authenticated, checked against the table's permission
  and bound to the session's tenant, like every `createRealtime` channel.
- A table with no channel in `liveChannels` is never announced.
- Your own action is not refetched twice: its result and its announcement
  carry the same `writeId`.

## Limits

- A viewer change is noticed when the next answer arrives, not before. To
  empty the cache at once, call `queryClient.reset()` after sign-out.
- `.readable()` is enforced where the schema is named: `defineQuery({ output })`
  and `readableRow`. A handler that returns rows without either sends every field.
- Without `live`, another user's write does not reach your cache; it is
  refreshed after `staleTime`, on window focus, or by your own actions.
- Live announcements stay inside one server process and one tenant. With
  several instances, a write on one is not announced by the others, and a
  write to a table shared by all tenants reaches only the writer's tenant.
- The connection does not reconnect by itself, and a write made between a
  query's answer and the subscription being confirmed is missed. Window
  focus and `staleTime` still apply.
- The answer includes table names and row ids as tags, so the browser sees
  them. Row ids are in the data anyway; table names are new information.
- Query input travels in the URL (`?_input=…`, at most 8 KB), so keep
  secrets out of query input.
