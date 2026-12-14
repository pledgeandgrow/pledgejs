import { loadTable, tableParams, type TableColumn } from '@pledgestack/kit';
import { DataTable } from '@pledgestack/kit/react';
import { products, requireContext } from '../../lib/app';
import { permissions } from '../../lib/permissions';

const productTable = tableParams(['name', 'category', 'price', 'stock'] as const, { defaultSort: 'name' });
const columns: TableColumn[] = [
  { key: 'name', label: 'Product', sortable: true },
  { key: 'category', label: 'Category', sortable: true },
  { key: 'price', label: 'Price', sortable: true },
  { key: 'stock', label: 'Stock', sortable: true },
];

// Server-rendered: forms and links work without client JS.
export const hydration = 'none';

/** Staff-only inventory: server-side sort/search/pagination, CSV export. */
export default async function AdminProductsPage({ searchParams }: { searchParams: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'products.manage');
  const state = productTable.parse(searchParams);
  const { rows, total } = await loadTable(await products(), ctx.tenant, state, { searchFields: ['name'] });
  return (
    <div className="container">
      <h2 className="section-title">Inventory</h2>
      <DataTable columns={columns} rows={rows} total={total} state={state} params={productTable} basePath="/admin/products" rowKey="id" exportable={false} />
    </div>
  );
}
