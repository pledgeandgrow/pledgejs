import { definePage } from 'pledgestack/client';
import { accountNames } from '../lib/accounts';
import { auditEvents, requireContext } from '../lib/app';
import { formatDiff, formatTime } from '../lib/format';
import { permissions } from '../lib/permissions';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in sprouts (*.sprout.tsx).
export const hydration = 'none';

export const metadata = { title: 'Audit log — Dashboard' };

const OUTCOME_COLOR: Record<string, string> = { success: 'green', denied: 'red' };

/** Who changed what: recorded automatically by every action(), PII redacted. */
export default definePage('/audit', {
  async loader() {
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'audit.read');
    const events = auditEvents(ctx.tenant).slice(0, 100);
    return { events, names: await accountNames(ctx.tenant.tenantId, events.flatMap((e) => e.actor ?? [])) };
  },
  component: ({ data: { events, names } }) => (
    <>
      <h1 data-section="audit">Audit log</h1>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Audit log table">
        <table>
          <caption>The latest 100 events of your organisation, newest first. Personal data in the changes is left out.</caption>
          <thead>
            <tr><th scope="col">When</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Target</th><th scope="col">Outcome</th><th scope="col">Changes</th></tr>
          </thead>
          <tbody>
            {events.length === 0 && <tr><td colSpan={6}>No events yet. Create or refund an order.</td></tr>}
            {events.map((e) => (
              <tr key={e.seq}>
                <td><time dateTime={e.at}>{formatTime(e.at)}</time></td>
                <td>{names.get(e.actor ?? '') ?? e.actor ?? 'anonymous'}</td>
                <td>{e.action}</td>
                <td>{e.target?.startsWith('orders/') ? <a href={`/${e.target}`}>{e.target.slice(0, 15)}…</a> : e.target ?? ''}</td>
                <td><span className={`badge ${OUTCOME_COLOR[e.outcome] ?? 'yellow'}`}>{e.outcome}</span></td>
                <td className="wrap">{formatDiff(e.diff)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  ),
});
