import { loadTable } from 'pledgestack/kit';
import { DataTable } from 'pledgestack/kit/react';
import { definePage, href } from 'pledgestack/client';
import { FlashMessage } from '../FlashMessage';
import { getDb, orders, requireContext } from '../lib/app';
import { takeFlash } from '../lib/flash';
import { formatDay, STATUS_COLOR } from '../lib/format';
import { permissions } from '../lib/permissions';
import type { OrderRow } from '../lib/schema';
import { columns, orderFilters, ordersTable, STATUSES } from './table';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in sprouts (*.sprout.tsx).
export const hydration = 'none';

export const metadata = { title: 'Orders — Dashboard' };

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
    const { rows, total } = await loadTable(orders(await getDb()), ctx.tenant, search, { searchFields: ['customer'], filters: orderFilters(search) });
    const filtered = Boolean(search.q) || search.status !== 'all' || search.page > 1;
    return { rows, total, empty: total === 0 && !filtered, canCreate: permissions.can(ctx.user, 'orders.create'), flash: await takeFlash() };
  },
  // `data` is the loader's return type and `search` the parsed table state: no annotations.
  component: ({ data, search }) => (
    <>
      <div className="page-head">
        <h1 data-section="orders">Orders</h1>
        {data.canCreate && <a className="button primary" href={href('/orders/new')}>New order</a>}
      </div>
      <FlashMessage flash={data.flash} />
      {data.empty && <p role="status">There are no orders yet. {data.canCreate ? <a href={href('/orders/new')}>Create the first one</a> : 'They appear here once an admin creates them.'}</p>}
      {/* A plain GET form: a filtered list has its own address to bookmark or send. */}
      <form method="get" action="/orders" role="search" className="filters">
        <label>Customer <input type="search" name="q" defaultValue={search.q} /></label>
        <label>
          Status
          <select name="status" defaultValue={search.status}>
            <option value="all">All</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <input type="hidden" name="sort" value={search.sort} />
        <input type="hidden" name="dir" value={search.dir} />
        <button type="submit" className="button">Filter</button>
        {(search.q || search.status !== 'all') && <a href="/orders">Show all orders</a>}
      </form>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Orders table">
        <DataTable
          caption="Orders of your organisation. The headings sort."
          columns={columns.map((c) => ({ ...c, render: cells[c.key] }))}
          rows={data.rows}
          total={data.total}
          state={search}
          params={ordersTable}
          basePath="/orders"
          exportPath="/api/orders"
          rowKey="id"
          searchable={false}
          columnPicker={false}
        />
      </div>
    </>
  ),
});

type Row = Record<string, unknown>;
const cells: Record<string, (row: Row) => React.ReactNode> = {
  customer: (row) => <a href={href('/orders/:id', { params: { id: String(row.id) } })}>{String(row.customer)}</a>,
  total: (row) => (row as OrderRow).total.format('en-US'),
  status: (row) => <span className={`badge ${STATUS_COLOR[(row as OrderRow).status ?? 'pending']}`}>{String(row.status)}</span>,
  placed_on: (row) => formatDay((row as OrderRow).placed_on),
};
