import { loadTable } from 'pledgestack/kit';
import { DataTable } from 'pledgestack/kit/react';
import { definePage, href } from 'pledgestack/client';
import { csrfToken, getDb, orders, requireContext } from '../lib/app';
import { permissions } from '../lib/permissions';
import type { OrderRow } from '../lib/schema';
import { columns, ordersTable } from './table';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in sprouts (*.sprout.tsx).
export const hydration = 'none';

/**
 * The table state (?page=2&sort=total&dir=desc&q=ann) is this page's search
 * schema. Exported as `search`, it types every link to /orders:
 * `href('/orders', { search: { sort: 'total' } })` compiles, `{ sort: 'price' }` does not.
 */
export const search = ordersTable;

export default definePage('/orders', {
  search,
  // Runs on the server; `search` is already validated (bad values → defaults).
  async loader({ search }) {
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'orders.read');
    const { rows, total } = await loadTable(orders(await getDb()), ctx.tenant, search, { searchFields: ['customer'] });
    return {
      rows,
      total,
      canRefund: permissions.can(ctx.user, 'orders.refund'),
      canCreate: permissions.can(ctx.user, 'orders.create'),
      csrf: await csrfToken(),
    };
  },
  // `data` is the loader's return type and `search` the parsed table state: no annotations.
  component: ({ data, search }) => (
    <div className="table-container">
      <h1>Orders</h1>
      {data.canCreate && <p><a className="badge blue" href={href('/orders/new')}>+ New order</a></p>}
      <DataTable
        columns={[
          ...columns,
          {
            key: 'actions',
            label: '',
            render: (row: Record<string, unknown>) =>
              data.canRefund && (row as OrderRow).status === 'paid' ? (
                <form method="post" action="/api/orders/refund">
                  <input type="hidden" name="_csrf" value={data.csrf} />
                  <input type="hidden" name="id" value={String(row.id)} />
                  <button type="submit" className="badge red">Refund</button>
                </form>
              ) : null,
          },
        ]}
        rows={data.rows}
        total={data.total}
        state={search}
        params={ordersTable}
        basePath="/orders"
        exportPath="/api/orders"
        rowKey="id"
      />
    </div>
  ),
});
