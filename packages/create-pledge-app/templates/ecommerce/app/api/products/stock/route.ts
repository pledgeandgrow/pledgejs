import { action, defineSchema, f, HttpError, sql } from 'pledgestack/kit';
import { auditLog, getDb, products, requireContext } from '../../../lib/app';
import { formError, formReply } from '../../../lib/flash';
import { permissions } from '../../../lib/permissions';

const SetStock = defineSchema('set_stock', {
  id: f.string({ max: 64 }),
  /** The number the page showed. */
  was: f.int({ min: 0, max: 100_000 }),
  stock: f.int({ min: 0, max: 100_000 }),
});

/** Staff set how many are left; the audit log keeps who changed it from what. */
const setStock = action(
  {
    name: 'products.stock', input: SetStock, permission: 'products.manage', permissions,
    audit: {
      log: auditLog,
      target: (input) => `products/${input.id}`,
      before: async (input) => ({ stock: input.was }),
      after: (product: { name: string; stock: number }) => ({ stock: product.stock }),
    },
  },
  async (input, ctx) => {
    // Only while nobody bought one or changed it: the new number was counted from the old one.
    const { rowsAffected } = await (await getDb()).execute(
      sql`UPDATE products SET stock = ${input.stock} WHERE tenant_id = ${ctx.tenant!.tenantId} AND id = ${input.id} AND stock = ${input.was}`,
    );
    const product = await (await products()).get(ctx.tenant!, input.id);
    if (!product) throw new HttpError(404, 'Product not found');
    if (rowsAffected !== 1) throw new HttpError(409, `The stock of ${product.name} changed from ${input.was} to ${product.stock} in the meantime. Please check it and save again.`);
    return { name: product.name, stock: input.stock };
  },
);

export async function POST(request: Request) {
  try {
    const result = await setStock.handleRequest(request, await requireContext());
    return formReply(result, request, { to: '/admin/products', ok: result.ok ? `${result.data.name}: the stock is now ${result.data.stock}.` : undefined });
  } catch (e) {
    return formError(e, request, '/admin/products');
  }
}
