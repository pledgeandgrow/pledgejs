import { Form } from 'pledgestack/kit/react';
import { FlashMessage } from '../../../FlashMessage';
import { csrfToken, requireContext } from '../../../lib/app';
import { takeFlash } from '../../../lib/flash';
import { permissions } from '../../../lib/permissions';
import { NewProduct } from '../../../lib/schema';

// Server-rendered: forms and links work without client JS.
export const hydration = 'none';

export const metadata = { title: 'Add a product — ShopWave' };

export default async function NewProductPage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'products.manage');
  const flash = await takeFlash();
  return (
    <div className="container">
      <p><a href="/admin/products">Inventory</a></p>
      <h1>Add a product</h1>
      <FlashMessage flash={flash} />
      <div className="panel">
        <Form action="/api/products" schema={NewProduct} csrfToken={await csrfToken()} errors={flash.errors} values={flash.values} submitLabel="Add product" />
      </div>
    </div>
  );
}
