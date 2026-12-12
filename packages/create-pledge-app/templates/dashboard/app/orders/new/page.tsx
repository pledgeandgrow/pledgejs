import { Form } from '@pledgestack/kit/react';
import { csrfToken, requireContext } from '../../lib/app';
import { permissions } from '../../lib/permissions';
import { Order } from '../../lib/schema';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in islands.
export const hydration = 'none';

export default async function NewOrderPage({ searchParams }: { searchParams: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'orders.create');
  return (
    <div className="table-container" style={{ padding: '1.5rem' }}>
      <h3>New order</h3>
      {searchParams.error && <p role="alert">Please check the highlighted fields.</p>}
      {/* Works without JavaScript (plain POST + CSRF field); enhanced with pending state and inline errors when hydrated. */}
      <Form action="/api/orders" schema={Order} csrfToken={await csrfToken()} redirectTo="/orders" submitLabel="Create order" />
    </div>
  );
}
