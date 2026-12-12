import { HttpError } from '@pledgestack/kit';
import { csrfToken, products, requireContext } from '../../lib/app';
import { permissions } from '../../lib/permissions';

// Server-rendered: forms and links work without client JS.
export const hydration = 'none';

export default async function ProductPage({ params }: { params: { slug: string } }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'catalog.read');
  const { rows } = await (await products()).list(ctx.tenant, { filters: { slug: params.slug }, pageSize: 1 });
  const product = rows[0];
  if (!product) throw new HttpError(404, 'Product not found');
  return (
    <div className="container">
      <h2 className="section-title">{product.name}</h2>
      <p className="price">{product.price.format('en-US')}</p>
      {/* Plain HTML form: works without JavaScript; CSRF-protected. */}
      <form method="post" action="/api/cart">
        <input type="hidden" name="_csrf" value={await csrfToken()} />
        <input type="hidden" name="slug" value={product.slug} />
        <label>Quantity <input type="number" name="quantity" min={1} max={Math.min(product.stock, 99)} defaultValue={1} /></label>
        <button className="filter active" disabled={product.stock === 0}>Add to cart</button>
      </form>
    </div>
  );
}
