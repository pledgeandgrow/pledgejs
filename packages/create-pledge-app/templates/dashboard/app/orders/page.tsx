import { loadTable } from '@pledgestack/kit';
import { DataTable } from '@pledgestack/kit/react';
import { csrfToken, getDb, orders, requireContext } from '../lib/app';
import { permissions } from '../lib/permissions';
import type { OrderRow } from '../lib/schema';
import { columns, ordersTable } from './table';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in islands.
export const hydration = 'none';

export default async function OrdersPage({ searchParams }: { searchParams: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'orders.read');
  const state = ordersTable.parse(searchParams);
  const { rows, total } = await loadTable(orders(await getDb()), ctx.tenant, state, { searchFields: ['customer'] });
  const canRefund = permissions.can(ctx.user, 'orders.refund');
  const csrf = await csrfToken();

  return (
    <div className="table-container">
      <h3>Orders</h3>
      {permissions.can(ctx.user, 'orders.create') && <p><a className="badge blue" href="/orders/new">+ New order</a></p>}
      <DataTable
        columns={[
          ...columns,
          {
            key: 'actions',
            label: '',
            render: (row: Record<string, unknown>) =>
              canRefund && (row as OrderRow).status === 'paid' ? (
                <form method="post" action="/api/orders/refund">
                  <input type="hidden" name="_csrf" value={csrf} />
                  <input type="hidden" name="id" value={String(row.id)} />
                  <button type="submit" className="badge red">Refund</button>
                </form>
              ) : null,
          },
        ]}
        rows={rows}
        total={total}
        state={state}
        params={ordersTable}
        basePath="/orders"
        exportPath="/api/orders"
        rowKey="id"
      />
    </div>
  );
}
