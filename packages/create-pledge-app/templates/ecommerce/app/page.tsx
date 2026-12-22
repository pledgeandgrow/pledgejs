import { defineSearchParams, sp } from 'pledgestack/kit';
import { products, requireContext } from './lib/app';
import { permissions } from './lib/permissions';

/** Catalog filters live in the URL, validated: ?category=home&sort=price. */
const catalogParams = defineSearchParams({
  category: sp.enum(['all', 'electronics', 'home', 'sports', 'accessories'] as const),
  sort: sp.enum(['name', 'price'] as const),
  q: sp.string({ max: 80 }),
});

// Server-rendered: forms and links work without client JS.
export const hydration = 'none';

export default async function CatalogPage({ searchParams }: { searchParams: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'catalog.read');
  const params = catalogParams.parse(searchParams);
  const { rows } = await (await products()).list(ctx.tenant, {
    pageSize: 100,
    sort: params.sort,
    filters: params.category === 'all' ? {} : { category: params.category },
    q: params.q || undefined,
    searchFields: ['name'],
  });
  return (
    <div className="container">
      <h1 className="section-title">Shop</h1>
      <form method="get" className="filters" role="search">
        <label htmlFor="catalog-q" className="visually-hidden">Search products</label>
        <input id="catalog-q" type="search" name="q" defaultValue={params.q} placeholder="Search products…" className="filter" />
        <input type="hidden" name="category" value={params.category} />
        <button className="filter">Search</button>
      </form>
      <div className="filters">
        {(['all', 'electronics', 'home', 'sports', 'accessories'] as const).map((c) => (
          <a key={c} className={`filter ${params.category === c ? 'active' : ''}`} href={catalogParams.href('/', { ...params, category: c })}>{c}</a>
        ))}
        <a className="filter" href={catalogParams.href('/', { ...params, sort: params.sort === 'price' ? 'name' : 'price' })}>sort: {params.sort}</a>
      </div>
      {rows.length === 0 && (
        <p role="status">No products match{params.q ? <> “{params.q}”</> : null}. <a href="/" className="link">Clear the filters</a></p>
      )}
      <div className="products">
        {rows.map((p) => (
          <a key={p.id} href={`/products/${p.slug}`} className="product">
            <div className="body">
              <h2>{p.name}</h2>
              <div className="category">{p.category}</div>
              <div className="price">{p.price.format('en-US')}</div>
              <div className="category">{p.stock > 0 ? `${p.stock} in stock` : 'Sold out'}</div>
            </div>
          </a>
        ))}
      </div>
    </div>
  );
}
