import { action, HttpError, Money, sql } from 'pledgestack/kit';
import { auditLog, getDb, products, requireContext } from '../../lib/app';
import { formError, formReply } from '../../lib/flash';
import { permissions } from '../../lib/permissions';
import { NewProduct } from '../../lib/schema';

/** `Café au lait, 250 g` → `cafe-au-lait-250-g`: the product's address, /products/<slug>. */
function slugOf(name: string): string {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 64).replace(/-+$/, '');
}

/** Staff add a product; it is for sale at once. */
const addProduct = action(
  { name: 'products.create', input: NewProduct, permission: 'products.manage', permissions, audit: { log: auditLog, target: (input) => `products/${slugOf(input.name)}` } },
  async (input, ctx) => {
    const slug = slugOf(input.name);
    if (slug.length < 2) throw new HttpError(422, 'The name needs at least two letters or digits from A to Z: they become the address of the product');
    if (input.price.compare(Money.zero('USD')) <= 0) throw new HttpError(422, 'The price must be more than zero');
    const taken = async () => (await (await getDb()).query(sql`SELECT id FROM products WHERE tenant_id = ${ctx.tenant!.tenantId} AND slug = ${slug}`)).length > 0;
    const duplicate = () => new HttpError(409, `There is already a product at /products/${slug}. Give this one another name.`);
    if (await taken()) throw duplicate();
    return (await products()).create(ctx.tenant!, { ...input, slug }).catch(async (e: unknown) => {
      // Two people added it at the same moment: the database keeps the first.
      throw (await taken()) ? duplicate() : e;
    });
  },
);

export async function POST(request: Request) {
  try {
    const result = await addProduct.handleRequest(request, await requireContext());
    return formReply(result, request, { to: '/admin/products', errorTo: '/admin/products/new', ok: result.ok ? `${result.data.name} is now for sale.` : undefined });
  } catch (e) {
    return formError(e, request, '/admin/products/new');
  }
}
