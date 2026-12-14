import { DataTable } from '@pledgestack/kit/react';
import { TENANT } from '../lib/flags';
import { requirePage } from '../lib/session';
import { customerColumns, customerPage, customersTable } from '../lib/tables';

export const hydration = 'none';
export const metadata = { title: 'Customers · Ops Console' };

/** Customer list: always masked. Sorting, search and paging live in the URL (validated). */
export default async function CustomersPage({ searchParams }: { searchParams: Record<string, string> }) {
  const { ops, user } = await requirePage('customers.read');
  const state = customersTable.parse(searchParams);
  const { rows, total } = await customerPage(ops.db, ops.keyring, state);
  const csv = await ops.flags.isEnabled('customers.csv-export', { tenant: TENANT, user });
  return (
    <>
      <h1>Customers</h1>
      <p className="muted">Personal data is masked. Open a customer to reveal it — that requires a second factor and is audited.</p>
      <DataTable
        columns={[
          { ...customerColumns[0], render: (r) => <a href={`/customers/${String(r.id)}`}>{String(r.name)}</a> },
          ...customerColumns.slice(1),
        ]}
        rows={rows}
        total={total}
        state={state}
        params={customersTable}
        basePath="/customers"
        exportable={csv}
        exportPath="/api/customers/csv"
        rowKey="id"
        caption={`${total} customers`}
      />
    </>
  );
}
