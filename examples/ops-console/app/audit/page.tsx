import { defineSearchParams, sp } from '@pledgestack/kit';
import { listAudit, verifyStoredChain } from '../lib/audit';
import { requirePage } from '../lib/session';

export const hydration = 'none';
export const metadata = { title: 'Audit log · Ops Console' };

const Params = defineSearchParams({
  action: sp.string({ max: 64 }).optional(),
  actor: sp.string({ max: 64 }).optional(),
  outcome: sp.enum(['any', 'success', 'denied', 'invalid', 'error'] as const).default('any'),
  before: sp.int({ min: 1 }).optional(),
});

/** Who did what, newest first. The hash chain is verified on every view. */
export default async function AuditPage({ searchParams }: { searchParams: Record<string, string> }) {
  const { ops } = await requirePage('audit.read');
  const p = Params.parse(searchParams);
  const events = await listAudit(ops.db, { action: p.action, actor: p.actor, outcome: p.outcome === 'any' ? undefined : p.outcome, before: p.before, limit: 100 });
  const chain = await verifyStoredChain(ops.db);
  const last = events.at(-1);
  return (
    <>
      <h1>Audit log</h1>
      <p data-testid="chain" className={chain.ok ? 'ok' : 'bad'}>
        {chain.ok ? `Hash chain intact: ${chain.count} events verified.` : `Hash chain BROKEN at event ${chain.brokenAt}: ${chain.reason}`}
      </p>
      <form method="get" action="/audit" className="inline">
        <label>Action starts with<input name="action" defaultValue={p.action} maxLength={64} /></label>
        <label>Actor id<input name="actor" defaultValue={p.actor} maxLength={64} /></label>
        <label>Outcome
          <select name="outcome" defaultValue={p.outcome}>
            {['any', 'success', 'denied', 'invalid', 'error'].map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
        <button type="submit">Filter</button>
      </form>
      <table>
        <thead><tr><th>#</th><th>When (UTC)</th><th>Actor</th><th>Action</th><th>Target</th><th>Outcome</th><th>Details</th></tr></thead>
        <tbody>
          {events.length === 0 && <tr><td colSpan={7}>No events.</td></tr>}
          {events.map((e) => (
            <tr key={e.seq} data-action={e.action} data-outcome={e.outcome}>
              <td>{e.seq}</td>
              <td>{e.at.replace('T', ' ').slice(0, 19)}</td>
              <td>{e.actor ?? 'anonymous'}</td>
              <td>{e.action}</td>
              <td>{e.target ?? ''}</td>
              <td>{e.outcome}</td>
              <td className="muted">
                {e.diff ? Object.entries(e.diff).map(([k, d]) => `${k}: ${String(d.from ?? '∅')} → ${String(d.to ?? '∅')}`).join('; ') : ''}
                {e.meta ? ` ${Object.entries(e.meta).map(([k, v]) => `${k}=${String(v)}`).join(' ')}` : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {events.length === 100 && last && <a href={`/audit?before=${last.seq}`}>Older events</a>}
    </>
  );
}
