import type { PageInputProps } from 'pledgestack';
import { defineSearchParams, sp } from 'pledgestack/kit';
import { Flash, flash } from '../lib/flash';
import { permissions } from '../lib/permissions';
import { listRefunds } from '../lib/refunds';
import { REFUND_STATUSES } from '../lib/schema';
import { csrfToken, hasRecentStepUp, requirePage } from '../lib/session';

export const hydration = 'none';
export const metadata = { title: 'Refunds · Ops Console' };

export const input = {
  searchParams: defineSearchParams({
    ...Flash.spec,
    status: sp.enum(['pending', ...REFUND_STATUSES.filter((s) => s !== 'pending'), 'all'] as const).default('pending'),
  }),
};

/**
 * The approval queue. Approve/Reject buttons are hidden on refunds you
 * requested yourself — and the server refuses them anyway (two-person rule).
 */
export default async function RefundsPage({ searchParams }: PageInputProps<typeof input>) {
  const ctx = await requirePage('refunds.read');
  const { ops, user } = ctx;
  const { status } = searchParams;
  const rows = await listRefunds(ops.db, status === 'all' ? undefined : status);
  const canDecide = permissions.can(user, 'refunds.decide');
  const f = flash(searchParams);
  const csrf = await csrfToken();
  return (
    <>
      <h1>Refunds</h1>
      {f.message && <p role="alert">{f.message}</p>}
      {f.requested && <p role="status">Refund requested. Another admin must approve it.</p>}
      {f.decided && <p role="status">Decision recorded.</p>}
      <nav aria-label="Filter" style={{ display: 'flex', gap: '1rem' }}>
        {(['pending', 'approved', 'rejected', 'all'] as const).map((s) => <a key={s} href={`/refunds?status=${s}`} aria-current={s === status ? 'page' : undefined}>{s}</a>)}
      </nav>
      {canDecide && !hasRecentStepUp(ctx) && <p className="muted">Deciding asks for your authenticator code first.</p>}
      <table>
        <caption>{rows.length} {status === 'all' ? '' : status} refunds</caption>
        <thead><tr><th>Order</th><th>Amount</th><th>Reason</th><th>Requested by</th><th>Status</th><th>Decision</th></tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={6}>Nothing here.</td></tr>}
          {rows.map((r) => (
            <tr key={r.id} data-refund={r.id}>
              <td><a href={`/orders/${r.order_id}`}>{r.order_number}</a></td>
              <td>{r.amount.format('en-US')}</td>
              <td>{r.reason}</td>
              <td>{r.requested_by_name}<br /><span className="muted">{r.requested_at.toISOString().slice(0, 16).replace('T', ' ')}</span></td>
              <td>{r.status}{r.decided_by_name ? ` by ${r.decided_by_name}` : ''}</td>
              <td>
                {r.status === 'pending' && canDecide && r.requested_by !== user.id && (
                  <form method="post" action="/api/refunds/decide" className="inline">
                    <input type="hidden" name="_csrf" value={csrf} />
                    <input type="hidden" name="id" value={r.id} />
                    <button type="submit" name="decision" value="approve">Approve</button>
                    <button type="submit" name="decision" value="reject" className="secondary">Reject</button>
                  </form>
                )}
                {r.status === 'pending' && r.requested_by === user.id && <span className="muted">Waiting for another approver</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
