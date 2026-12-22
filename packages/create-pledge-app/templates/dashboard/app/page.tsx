import { Money } from 'pledgestack/kit';
import { definePage, href } from 'pledgestack/client';
import { getDb, orders, requireContext } from './lib/app';
import { permissions } from './lib/permissions';

// Server-rendered with no client JS: the page reads the database and
// secrets through ./lib/app (server-only). Interactive parts go in sprouts (*.sprout.tsx).
export const hydration = 'none';

/** Server-rendered overview: zero client JS. Interactive widgets belong in sprouts (*.sprout.tsx). */
export default definePage('/', {
  async loader() {
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'orders.read');
    const { rows, total } = await orders(await getDb()).list(ctx.tenant, { pageSize: 200 });
    const paid = rows.filter((o) => o.status === 'paid');
    const revenue = paid.reduce((sum, o) => sum.add(o.total), Money.zero('USD'));
    const refunded = rows.filter((o) => o.status === 'refunded').reduce((sum, o) => sum.add(o.total), Money.zero('USD'));
    return {
      user: ctx.user,
      stats: [
        { label: 'Revenue', value: revenue.format('en-US') },
        { label: 'Orders', value: String(total) },
        { label: 'Pending', value: String(rows.filter((o) => o.status === 'pending').length) },
        { label: 'Refunded', value: refunded.format('en-US') },
      ],
    };
  },
  component: ({ data }) => (
    <div>
      <h1 className="page-title">Overview</h1>
      <div className="stats">
        {data.stats.map((s) => (
          <div key={s.label} className="stat-card">
            <div className="label">{s.label}</div>
            <div className="value">{s.value}</div>
          </div>
        ))}
      </div>
      <div className="table-container" style={{ padding: '1.5rem' }}>
        <h2>Signed in as {data.user.id} ({data.user.role})</h2>
        <p style={{ color: 'var(--muted)' }}>
          Orders, refunds and the audit log are tenant-scoped, permission-checked on the server and CSRF-protected.
          Try a <code>demo_role=viewer</code> cookie to see the refund buttons disappear — and the API refuse them.
        </p>
        {/* A typed link: the route and its search params are checked against app/orders/page.tsx. */}
        <p><a className="badge blue" href={href('/orders', { search: { sort: 'total', dir: 'desc' } })}>Largest orders first</a></p>
      </div>
    </div>
  ),
});
