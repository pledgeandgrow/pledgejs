import { DataTable } from '@pledgestack/kit/react';
import { requirePage } from '../lib/session';
import { orderColumns, orderPage, ordersTable } from '../lib/tables';

export const hydration = 'none';
export const metadata = { title: 'Orders · Ops Console' };

export default async function OrdersPage({ searchParams }: { searchParams: Record<string, string> }) {
  const { ops } = await requirePage('orders.read');
  const state = ordersTable.parse(searchParams);
  const { rows, total } = await orderPage(ops.db, state);
  return (
    <>
      <h1>Orders</h1>
      <DataTable
        columns={[
          { ...orderColumns[0], render: (r) => <a href={`/orders/${String(r.id)}`}>{String(r.number)}</a> },
          { ...orderColumns[1], render: (r) => <a href={`/customers/${String(r.customer_id)}`}>{String(r.customer_id)}</a> },
          ...orderColumns.slice(2),
        ]}
        rows={rows}
        total={total}
        state={state}
        params={ordersTable}
        basePath="/orders"
        exportable={false}
        rowKey="id"
        caption={`${total} orders`}
      />
    </>
  );
}
