/**
 * A small real app for the browser tests of the schema-driven table and
 * form: SQLite, a tenant-scoped repository, `defineTable`, `readSelection`
 * and `action()`, rendered on the server as an app would. Bundled by
 * esbuild in data-table.spec.ts.
 */
import { renderToString } from 'react-dom/server';
import { action, issueCsrfToken } from '../../packages/kit/src/action';
import { createAuditLog } from '../../packages/kit/src/audit';
import { openSqlite } from '../../packages/kit/src/db';
import { formFieldsFor } from '../../packages/kit/src/field-visibility';
import { definePermissions } from '../../packages/kit/src/permissions';
import { DataTable } from '../../packages/kit/src/react';
import { defineSchema, f } from '../../packages/kit/src/schema';
import { defineTable, readSelection } from '../../packages/kit/src/schema-table';
import { createRepository, tenantScope } from '../../packages/kit/src/tenancy';
import { Order } from './shared';

const permissions = definePermissions({ roles: { manager: ['orders.cost', 'orders.price'], clerk: [] } });
const tenant = tenantScope('acme');
const viewers = {
  manager: { user: { id: 'm', role: 'manager' }, tenant },
  clerk: { user: { id: 'c', role: 'clerk' }, tenant },
};
const CITIES = ['Amsterdam', 'Berlin', 'Copenhagen', 'Dublin'];

const html = (title: string, body: string, script?: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>` +
  `<style>body{font:14px system-ui;margin:16px}[data-pledge-table-scroll]{max-width:520px}th,td{padding:4px 8px;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}[data-resize]:focus{outline:2px solid Highlight}</style>` +
  `</head><body><main><h1>${title}</h1>${body}</main>${script ? `<script src="${script}"></script>` : ''}</body></html>`;

export async function createApp() {
  const db = await openSqlite(':memory:');
  await db.exec(Order.createTableSql('sqlite'));
  const orders = createRepository(db, Order);
  for (let i = 0; i < 12; i++) {
    await orders.create(tenant, {
      title: `Order ${String.fromCharCode(65 + i)}`,
      status: i % 3 === 0 ? 'closed' : 'open',
      customer: `Customer ${i + 1} of the long-named trading company`,
      city: CITIES[i % CITIES.length],
      due: new Date(Date.UTC(2026, 11, 1 + i)),
      cost: 10 * (12 - i),
    });
  }
  const table = defineTable(orders, { permissions, columns: ['title', 'status', 'customer', 'city', 'due', 'cost'], defaultSort: 'title', pageSize: 8 });
  const Patch = defineSchema('order_patch', { title: f.string({ min: 3 }), status: f.enum(['open', 'closed'] as const), cost: f.number().optional().writable('orders.price') });
  const create = action({ name: 'orders.create', input: Patch, permissions, audit: { log: createAuditLog() } }, (input) => input);
  const state = { selections: [] as unknown[], submissions: [] as unknown[], posts: 0 };

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const [, who, rest] = /^\/(manager|clerk)(\/.*)$/.exec(url.pathname) ?? [];
    if (!who) return new Response('not found', { status: 404 });
    const viewer = viewers[who as keyof typeof viewers];
    const base = `/${who}/orders`;
    if (request.method === 'POST') state.posts++;

    if (rest === '/orders' && request.method === 'GET') {
      const { token, setCookie } = issueCsrfToken();
      let view;
      const tableState = table.params.parse(url.searchParams);
      try {
        view = await table.load(viewer, tableState);
      } catch (e) {
        const status = (e as { status?: number }).status ?? 500;
        return new Response(html('Refused', `<p role="alert">${status}</p>`), { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      const body = renderToString(
        <DataTable {...view} state={tableState} params={table.params} basePath={base} caption="Orders" resizable
          selection={{ action: `${base}/bulk`, csrfToken: token, actions: [{ value: 'close', label: 'Close selected' }, { value: 'delete', label: 'Delete selected' }] }} />,
      );
      return new Response(html('Orders', body, '/enhance.js'), { headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': setCookie } });
    }
    if (rest === '/orders/bulk') {
      const selection = await readSelection(request, ['close', 'delete']);
      state.selections.push(selection);
      if (!selection.ok) return new Response(html('Refused', `<p role="alert">${selection.error}</p>`), { status: selection.status, headers: { 'content-type': 'text/html; charset=utf-8' } });
      for (const id of selection.ids) {
        if (selection.action === 'close') await orders.update(tenant, id, { status: 'closed' });
        else await orders.remove(tenant, id);
      }
      return new Response(null, { status: 303, headers: { location: base } });
    }
    if (rest === '/form' && request.method === 'GET') {
      const { token, setCookie } = issueCsrfToken();
      const fields = formFieldsFor(Patch, viewer, permissions);
      const boot = `<div id="root"></div><script>window.__FORM__=${JSON.stringify({ action: `/${who}/form/submit`, csrfToken: token, fields }).replace(/</g, '\\u003c')}</script>`;
      return new Response(html('New order', boot, '/form.js'), { headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': setCookie } });
    }
    if (rest === '/form/submit') {
      const result = await create.handleRequest(request, viewer);
      state.submissions.push(result);
      return Response.json(result, { status: result.ok ? 200 : result.status });
    }
    return new Response('not found', { status: 404 });
  }
  return { handle, state, close: () => db.close() };
}
