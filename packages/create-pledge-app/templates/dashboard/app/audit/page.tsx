import { definePage } from 'pledgestack/client';
import { auditSink, requireContext } from '../lib/app';
import { permissions } from '../lib/permissions';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in islands.
export const hydration = 'none';

/** Who changed what: recorded automatically by every action(), PII redacted. */
export default definePage('/audit', {
  async loader() {
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'audit.read');
    return { events: [...auditSink.events].reverse().slice(0, 100) };
  },
  component: ({ data: { events } }) => (
    <div className="table-container">
      <h3>Audit log</h3>
      <table className="table">
        <thead>
          <tr><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Outcome</th><th>Changes</th></tr>
        </thead>
        <tbody>
          {events.length === 0 && <tr><td colSpan={6}>No events yet — create or refund an order.</td></tr>}
          {events.map((e) => (
            <tr key={e.seq}>
              <td>{e.at}</td>
              <td>{e.actor ?? 'anonymous'}</td>
              <td>{e.action}</td>
              <td>{e.target ?? ''}</td>
              <td><span className={`badge ${e.outcome === 'success' ? 'green' : e.outcome === 'denied' ? 'red' : 'yellow'}`}>{e.outcome}</span></td>
              <td>{e.diff ? Object.entries(e.diff).map(([k, v]) => `${k}: ${String(v.from)} → ${String(v.to)}`).join('; ') : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ),
});
