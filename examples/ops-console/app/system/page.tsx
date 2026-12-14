import { fullStatus } from '../lib/health';
import { requirePage } from '../lib/session';

export const hydration = 'none';
export const metadata = { title: 'Health · Ops Console' };

/** Operational health: database, migrations, audit chain, retention, sessions, process. */
export default async function HealthPage() {
  const { ops } = await requirePage('ops.read');
  const { checks, facts } = await fullStatus(ops);
  return (
    <>
      <h1>Health</h1>
      <table>
        <caption>Checks</caption>
        <thead><tr><th>Check</th><th>State</th><th>Detail</th></tr></thead>
        <tbody>
          {checks.map((c) => (
            <tr key={c.name} data-check={c.name}><td>{c.name}</td><td className={c.ok ? 'ok' : 'bad'}>{c.ok ? 'ok' : 'failing'}</td><td>{c.detail}</td></tr>
          ))}
        </tbody>
      </table>
      <section className="card">
        <h2>Process</h2>
        <dl className="kv">{facts.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </section>
      <p className="muted">Probes: <code>/health</code> (liveness), <code>/ready</code> (draining), <code>/api/readyz</code> (database).</p>
    </>
  );
}
