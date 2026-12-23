import { defineSearchParams, pageParams, sp } from 'pledgestack/kit';
import { products, requireContext } from './lib/app';
import { CATEGORY, stockText } from './lib/labels';
import { permissions } from './lib/permissions';

const CATEGORIES = ['all', 'electronics', 'home', 'sports', 'accessories'] as const;

/** Catalog filters live in the URL, validated: ?category=home&sort=price. */
const catalogParams = defineSearchParams({
  category: sp.enum(CATEGORIES),
  sort: sp.enum(['name', 'price'] as const),
  q: sp.string({ max: 80 }),
  ...pageParams({ pageSize: 24 }),
});

// Server-rendered: forms and links work without client JS.
export const hydration = 'none';

export const metadata = {
  title: 'Shop — ShopWave',
  // One address for search engines, however the list is filtered or sorted.
  alternates: { canonical: '/' },
};

export default async function CatalogPage({ searchParams }: { searchParams: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'catalog.read');
  const params = catalogParams.parse(searchParams);
  const { rows, total } = await (await products()).list(ctx.tenant, {
    page: params.page,
    pageSize: params.pageSize,
    sort: params.sort,
    filters: params.category === 'all' ? {} : { category: params.category },
    q: params.q || undefined,
    searchFields: ['name'],
  });
  const pages = Math.max(1, Math.ceil(total / params.pageSize));
  const filtered = params.category !== 'all' || Boolean(params.q);
  return (
    <div className="container">
      <h1>Shop</h1>
      <form method="get" className="filters" role="search">
        <label>Search products <input type="search" name="q" defaultValue={params.q} /></label>
        <label>
          Sort by
          <select name="sort" defaultValue={params.sort}>
            <option value="name">Name</option>
            <option value="price">Price, lowest first</option>
          </select>
        </label>
        <input type="hidden" name="category" value={params.category} />
        <button type="submit" className="button">Apply</button>
      </form>
      <nav className="filters" aria-label="Categories">
        {CATEGORIES.map((c) => (
          <a key={c} className="button" aria-current={params.category === c ? 'page' : undefined} href={catalogParams.href('/', { ...params, category: c, page: 1 })}>
            {c === 'all' ? 'All' : CATEGORY[c]}
          </a>
        ))}
      </nav>
      {rows.length === 0 && !filtered && params.page === 1 && (
        <p role="status">
          There is nothing for sale yet.
          {permissions.can(ctx.user, 'products.manage') && <> <a href="/admin/products/new">Add the first product</a></>}
        </p>
      )}
      {rows.length === 0 && (filtered || params.page > 1) && (
        <p role="status">No products match{params.q ? <> “{params.q}”</> : null}. <a href="/">Show all products</a></p>
      )}
      <div className="products">
        {rows.map((p) => (
          <a key={p.id} href={`/products/${p.slug}`} className="product">
            <h2>{p.name}</h2>
            <p className="muted">{CATEGORY[p.category]}</p>
            <p className="price">{p.price.format('en-US')}</p>
            <p className="muted">{stockText(p.stock)}</p>
          </a>
        ))}
      </div>
      {pages > 1 && (
        <nav aria-label="Pages" className="inline">
          {params.page > 1 && <a rel="prev" href={catalogParams.href('/', { ...params, page: params.page - 1 })}>Previous</a>}
          <span>Page {params.page} of {pages}</span>
          {params.page < pages && <a rel="next" href={catalogParams.href('/', { ...params, page: params.page + 1 })}>Next</a>}
        </nav>
      )}
    </div>
  );
}
