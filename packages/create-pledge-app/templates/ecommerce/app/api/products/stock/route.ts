import { action, defineSchema, f, HttpError } from 'pledgestack/kit';
import { auditLog, products, requireContext } from '../../../lib/app';
import { formError, formReply } from '../../../lib/flash';
import { permissions } from '../../../lib/permissions';

const SetStock = defineSchema('set_stock', { id: f.string({ max: 64 }), stock: f.int({ min: 0, max: 100_000 }) });

/** Staff set how many are left; the audit log keeps who changed it from what. */
const setStock = action(
  {
    name: 'products.stock', input: SetStock, permission: 'products.manage', permissions,
    audit: {
      log: auditLog,
      target: (input) => `products/${input.id}`,
      before: async (input, ctx) => {
        const product = await (await products()).get(ctx.tenant!, input.id);
        return product ? { stock: product.stock } : null;
      },
      after: (product: { name: string; stock: number }) => ({ stock: product.stock }),
    },
  },
  async (input, ctx) => {
    const product = await (await products()).update(ctx.tenant!, input.id, { stock: input.stock });
    if (!product) throw new HttpError(404, 'Product not found');
    return product;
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
