import { Form } from 'pledgestack/kit/react';
import { definePage, href } from 'pledgestack/client';
import { FlashMessage } from '../../FlashMessage';
import { csrfToken, requireContext } from '../../lib/app';
import { takeFlash } from '../../lib/flash';
import { permissions } from '../../lib/permissions';
import { NewOrder } from '../../lib/schema';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../../lib/app (server-only). Interactive parts go in sprouts (*.sprout.tsx).
export const hydration = 'none';

export const metadata = { title: 'New order — Dashboard' };

export default definePage('/orders/new', {
  async loader() {
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'orders.create');
    return { csrf: await csrfToken(), flash: await takeFlash() };
  },
  component: ({ data: { csrf, flash } }) => (
    <>
      <p><a href={href('/orders')}>All orders</a></p>
      <h1 data-section="orders">New order</h1>
      <FlashMessage flash={flash} />
      <div className="panel">
        {/* A plain POST with a CSRF field: it works without JavaScript, and comes back with the messages and values of a refused post. */}
        <Form action="/api/orders" schema={NewOrder} csrfToken={csrf} errors={flash.errors} values={flash.values} redirectTo={href('/orders')} submitLabel="Create order" />
      </div>
    </>
  ),
});
