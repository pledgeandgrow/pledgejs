import { defineSearchParams, sp } from '@pledgestack/kit';
import { Form } from '@pledgestack/kit/react';
import { definePage, href } from 'pledgestack/client';
import { csrfToken, requireContext } from '../../lib/app';
import { permissions } from '../../lib/permissions';
import { Order } from '../../lib/schema';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../../lib/app (server-only). Interactive parts go in islands.
export const hydration = 'none';

/** `?error=1` after a rejected no-JS post (anything else is ignored). */
export const search = defineSearchParams({ error: sp.boolean() });

export default definePage('/orders/new', {
  search,
  async loader() {
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'orders.create');
    return { csrf: await csrfToken() };
  },
  component: ({ data, search }) => (
    <div className="table-container" style={{ padding: '1.5rem' }}>
      <h3>New order</h3>
      {search.error && <p role="alert">Please check the highlighted fields.</p>}
      {/* Works without JavaScript (plain POST + CSRF field); enhanced with pending state and inline errors when hydrated. */}
      <Form action="/api/orders" schema={Order} csrfToken={data.csrf} redirectTo={href('/orders')} submitLabel="Create order" />
    </div>
  ),
});
