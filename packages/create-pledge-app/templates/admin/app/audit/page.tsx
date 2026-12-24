import { auditDays, auditEvents, flags, memberNames, requireContext } from '../lib/app';
import { permissions } from '../lib/permissions';

export const hydration = 'none';

export const metadata = { title: 'Audit log — Admin' };

const time = (iso: string) => `${new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23', timeZone: 'UTC' })} UTC`;

/** Who changed what: recorded by every action(), PII redacted, newest first. */
export default async function AuditPage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'audit.read');
  const events = await auditEvents(ctx);
  const names = await memberNames(ctx, events.slice(0, 200).flatMap((e) => e.actor ?? []));
  return (
    <main id="main" tabIndex={-1} data-section="audit">
      <h1>Audit log</h1>
      {/* Behind the feature flag of the same name: Settings turns it on. */}
      {(await flags.isEnabled('reports.export', ctx)) && (
        <p>Download: <a href="/api/audit/export?format=csv" download>CSV</a> or <a href="/api/audit/export?format=xlsx" download>Excel</a></p>
      )}
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Audit log table">
        <table>
          <caption>The last {await auditDays(ctx)} days, newest first: {Math.min(events.length, 200)} of {events.length} events</caption>
          <thead><tr><th scope="col">When</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Target</th><th scope="col">Outcome</th><th scope="col">Changes</th></tr></thead>
          <tbody>
            {events.length === 0 && <tr><td colSpan={6}>No events yet. Change a role or a setting.</td></tr>}
            {events.slice(0, 200).map((e) => (
              <tr key={e.seq} data-action={e.action}>
                <td><time dateTime={e.at}>{time(e.at)}</time></td>
                <td>{names.get(e.actor ?? '') ?? e.actor ?? 'anonymous'}</td>
                <td>{e.action}</td>
                <td>{e.target ?? ''}</td>
                <td><span className={`badge ${e.outcome === 'success' ? 'green' : e.outcome === 'denied' ? 'red' : 'yellow'}`}>{e.outcome}</span></td>
                <td className="wrap">{e.diff ? Object.entries(e.diff).map(([k, v]) => `${k}: ${String(v.from)} → ${String(v.to)}`).join('; ') : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
