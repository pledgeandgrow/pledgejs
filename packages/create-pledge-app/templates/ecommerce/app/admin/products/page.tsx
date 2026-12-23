import { CSRF_FIELD, loadTable, tableParams, type TableColumn } from 'pledgestack/kit';
import { DataTable } from 'pledgestack/kit/react';
import { FlashMessage } from '../../FlashMessage';
import { csrfToken, products, requireContext } from '../../lib/app';
import { takeFlash } from '../../lib/flash';
import { CATEGORY } from '../../lib/labels';
import { permissions } from '../../lib/permissions';
import type { ProductRow } from '../../lib/schema';

const productTable = tableParams(['name', 'category', 'price', 'stock'] as const, { defaultSort: 'name' });
const columns: TableColumn[] = [
  { key: 'name', label: 'Product', sortable: true },
  { key: 'category', label: 'Category', sortable: true },
  { key: 'price', label: 'Price', sortable: true },
  { key: 'stock', label: 'Stock', sortable: true },
];

// Server-rendered: forms and links work without client JS.
export const hydration = 'none';

export const metadata = { title: 'Inventory — ShopWave' };

/** Staff-only inventory: sort, search and change stock. */
export default async function AdminProductsPage({ searchParams }: { searchParams: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'products.manage');
  const state = { ...productTable.parse(searchParams), format: 'html' as const };
  const { rows, total } = await loadTable(await products(), ctx.tenant, state, { searchFields: ['name'] });
  const token = await csrfToken();
  const cells: Record<string, (p: ProductRow) => React.ReactNode> = {
    name: (p) => <a href={`/products/${p.slug}`}>{p.name}</a>,
    category: (p) => CATEGORY[p.category],
    price: (p) => p.price.format('en-US'),
    stock: (p) => (
      <form method="post" action="/api/products/stock" className="inline">
        <input type="hidden" name={CSRF_FIELD} value={token} />
        <input type="hidden" name="id" value={p.id} />
        {/* What this page showed: a sale in the meantime must not be overwritten. */}
        <input type="hidden" name="was" value={p.stock} />
        <input type="number" name="stock" min={0} max={100000} defaultValue={p.stock} required aria-label={`Stock of ${p.name}`} />
        <button type="submit" className="button" aria-label={`Save the stock of ${p.name}`}>Save</button>
      </form>
    ),
  };
  return (
    <div className="container">
      <h1>Inventory</h1>
      <FlashMessage flash={await takeFlash()} />
      <p><a className="button primary" href="/admin/products/new">Add a product</a></p>
      <form method="get" action="/admin/products" role="search" className="filters">
        <label>Search products <input type="search" name="q" defaultValue={state.q} /></label>
        <button type="submit" className="button">Search</button>
      </form>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Inventory table">
        <DataTable
          columns={columns.map((c) => ({ ...c, render: (row: Record<string, unknown>) => cells[c.key](row as ProductRow) }))}
          rows={rows} total={total} state={state} params={productTable} basePath="/admin/products" rowKey="id"
          exportable={false} searchable={false} columnPicker={false}
        />
      </div>
    </div>
  );
}
