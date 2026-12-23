import { definePage, href } from 'pledgestack/client';
import { orderTotals, requireContext } from './lib/app';
import { demoMode } from './lib/demo';
import { permissions } from './lib/permissions';

// Server-rendered with no client JS: the page reads the database and
// secrets through ./lib/app (server-only). Interactive parts go in sprouts (*.sprout.tsx).
export const hydration = 'none';

export const metadata = { title: 'Overview — Dashboard' };

export default definePage('/', {
  async loader() {
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'orders.read');
    return { user: ctx.user, totals: await orderTotals(ctx.tenant) };
  },
  component: ({ data: { user, totals } }) => (
    <>
      <h1 data-section="overview">Overview</h1>
      {/* Every number opens the orders behind it. */}
      <dl className="stats">
        <div><dt>Revenue (paid orders)</dt><dd>{totals.paid.sum.format('en-US')}</dd></div>
        <div><dt>Pending</dt><dd><a href={href('/orders', { search: { status: 'pending' } })}>{totals.pending.count}</a></dd></div>
        <div><dt>Paid</dt><dd><a href={href('/orders', { search: { status: 'paid' } })}>{totals.paid.count}</a></dd></div>
        <div><dt>Refunded</dt><dd>{totals.refunded.sum.format('en-US')}</dd></div>
      </dl>
      <div className="panel">
        <h2>Your role: {user.role}</h2>
        <p className="muted">
          Orders, refunds and the audit log are limited to your organisation and checked on the server for every request.
          {demoMode() && ' Switch the demo role at the top to see what support staff and viewers get.'}
        </p>
        {/* A typed link: the route and its search params are checked against app/orders/page.tsx. */}
        <a className="button" href={href('/orders', { search: { sort: 'total', dir: 'desc' } })}>Largest orders first</a>
      </div>
    </>
  ),
});
