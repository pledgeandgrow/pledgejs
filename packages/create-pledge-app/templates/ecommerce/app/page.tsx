import { defineSearchParams, sp } from 'pledgestack/kit';
import { products, requireContext } from './lib/app';
import { CATEGORY, stockText } from './lib/labels';
import { permissions } from './lib/permissions';

const CATEGORIES = ['all', 'electronics', 'home', 'sports', 'accessories'] as const;

/** Catalog filters live in the URL, validated: ?category=home&sort=price. */
const catalogParams = defineSearchParams({
  category: sp.enum(CATEGORIES),
  sort: sp.enum(['name', 'price'] as const),
  q: sp.string({ max: 80 }),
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
  const { rows } = await (await products()).list(ctx.tenant, {
    pageSize: 100,
    sort: params.sort,
    filters: params.category === 'all' ? {} : { category: params.category },
    q: params.q || undefined,
    searchFields: ['name'],
  });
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
          <a key={c} className="button" aria-current={params.category === c ? 'page' : undefined} href={catalogParams.href('/', { ...params, category: c })}>
            {c === 'all' ? 'All' : CATEGORY[c]}
          </a>
        ))}
      </nav>
      {rows.length === 0 && (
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
    </div>
  );
}
