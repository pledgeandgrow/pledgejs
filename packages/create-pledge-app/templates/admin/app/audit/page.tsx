import { auditSink, requireContext } from '../lib/app';
import { permissions } from '../lib/permissions';

export const hydration = 'none';

/** Who changed what: recorded by every action(), PII redacted, newest first. */
export default async function AuditPage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'audit.read');
  const events = [...auditSink().events].filter((e) => !e.tenant || e.tenant === ctx.user.tenantId).reverse().slice(0, 200);
  return (
    <main>
      <h1>Audit log</h1>
      <table>
        <caption>Latest {events.length} events</caption>
        <thead><tr><th scope="col">When</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Target</th><th scope="col">Outcome</th><th scope="col">Changes</th></tr></thead>
        <tbody>
          {events.length === 0 && <tr><td colSpan={6}>No events yet — change a role or a setting.</td></tr>}
          {events.map((e) => (
            <tr key={e.seq} data-action={e.action}>
              <td>{e.at}</td>
              <td>{e.actor ?? 'anonymous'}</td>
              <td>{e.action}</td>
              <td>{e.target ?? ''}</td>
              <td>{e.outcome}</td>
              <td>{e.diff ? Object.entries(e.diff).map(([k, v]) => `${k}: ${String(v.from)} → ${String(v.to)}`).join('; ') : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
