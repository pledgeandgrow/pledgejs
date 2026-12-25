import type { PageInputProps } from 'pledgestack';
import { CSRF_FIELD, defineSchema, f, HttpError } from 'pledgestack/kit';
import { FlashMessage } from '../../FlashMessage';
import { csrfToken, products, requireContext, STORE } from '../../lib/app';
import { takeFlash } from '../../lib/flash';
import { CATEGORY, stockText } from '../../lib/labels';
import { permissions } from '../../lib/permissions';

// Server-rendered: forms and links work without client JS.
export const hydration = 'none';

/** Checked before the page runs: params the schema refuses are a 404. */
export const input = { params: defineSchema('product_params', { slug: f.string({ pattern: /^[a-z0-9-]{1,64}$/ }) }) };

async function findProduct(slug: string) {
  return (await (await products()).list(STORE, { filters: { slug }, pageSize: 1 })).rows[0];
}

// What search results and shared links show. generateMetadata receives the route params directly.
export async function generateMetadata(params: { slug: string }) {
  const product = await findProduct(params.slug);
  if (!product) return { title: 'Product not found — ShopWave' };
  const description = `${product.name} for ${product.price.format('en-US')}. ${stockText(product.stock)}.`;
  return { title: `${product.name} — ShopWave`, description, openGraph: { title: product.name, description } };
}

export default async function ProductPage({ params }: PageInputProps<typeof input>) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'catalog.read');
  const product = await findProduct(params.slug);
  if (!product) throw new HttpError(404, 'Product not found');
  return (
    <div className="container">
      <p><a href="/">Back to the shop</a></p>
      <h1>{product.name}</h1>
      <FlashMessage flash={await takeFlash()} />
      <p className="price">{product.price.format('en-US')}</p>
      <p>{CATEGORY[product.category]} · {stockText(product.stock)}</p>
      {/* Plain HTML form: works without JavaScript; CSRF-protected. */}
      {product.stock > 0 && permissions.can(ctx.user, 'cart.write') && (
        <form method="post" action="/api/cart" className="filters">
          <input type="hidden" name={CSRF_FIELD} value={await csrfToken()} />
          <input type="hidden" name="slug" value={product.slug} />
          <label>Quantity <input type="number" name="quantity" min={1} max={Math.min(product.stock, 99)} defaultValue={1} required /></label>
          <button type="submit" className="button primary">Add to cart</button>
        </form>
      )}
    </div>
  );
}
