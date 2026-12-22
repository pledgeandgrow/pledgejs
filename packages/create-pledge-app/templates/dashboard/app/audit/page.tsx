import { definePage } from 'pledgestack/client';
import { auditSink, requireContext } from '../lib/app';
import { permissions } from '../lib/permissions';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in sprouts (*.sprout.tsx).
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
      <h1>Audit log</h1>
      <table className="table">
        <thead>
          <tr><th scope="col">When</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Target</th><th scope="col">Outcome</th><th scope="col">Changes</th></tr>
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
