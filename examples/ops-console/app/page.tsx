import { Money, sql } from '@pledgestack/kit';
import { requirePage } from './lib/session';

export const hydration = 'none';
export const metadata = { title: 'Overview · Ops Console' };

/** Overview: today's numbers and what is waiting for a decision. Server-rendered, no client JS. */
export default async function OverviewPage() {
  const { ops, user } = await requirePage('dashboard.read');
  const [counts] = await ops.db.query<{ customers: number; orders: number; revenue: number; refunded: number; pending: number }>(sql`SELECT
      (SELECT COUNT(*) FROM customers WHERE erased_at IS NULL) AS customers,
      (SELECT COUNT(*) FROM orders) AS orders,
      (SELECT COALESCE(SUM(total), 0) FROM orders) AS revenue,
      (SELECT COALESCE(SUM(refunded), 0) FROM orders) AS refunded,
      (SELECT COUNT(*) FROM refunds WHERE status = 'pending') AS pending`);
  const usd = (minor: number) => Money.fromMinor(BigInt(minor), 'USD').format('en-US');
  return (
    <>
      <h1>Overview</h1>
      <p className="muted">Signed in as {user.name} ({user.role}).</p>
      <dl className="grid">
        <div className="card stat"><dt>Active customers</dt><dd>{counts.customers}</dd></div>
        <div className="card stat"><dt>Orders</dt><dd>{counts.orders}</dd></div>
        <div className="card stat"><dt>Gross revenue</dt><dd>{usd(Number(counts.revenue))}</dd></div>
        <div className="card stat"><dt>Refunded</dt><dd>{usd(Number(counts.refunded))}</dd></div>
        <div className="card stat"><dt>Refunds awaiting approval</dt><dd><a href="/refunds">{counts.pending}</a></dd></div>
      </dl>
    </>
  );
}
