import type { PageInputProps } from 'pledgestack';
import { randomUUID } from 'node:crypto';
import { CONFIRM_FIELD, HttpError, SUBMISSION_FIELD, sql } from 'pledgestack/kit';
import { ERASE_PHRASE } from '../../lib/actions';
import { customerView, getCustomer, hasReveal } from '../../lib/customers';
import { Flash, flash } from '../../lib/flash';
import { isId } from '../../lib/paths';
import { permissions } from '../../lib/permissions';
import { csrfToken, requirePage } from '../../lib/session';

export const hydration = 'none';
/** Params that are no id are a 404, before the page runs. */
export const input = {
  params: (v: unknown): v is { id: string } => isId((v as { id?: unknown }).id, 'cus'),
  searchParams: Flash,
};
export const metadata = { title: 'Customer · Ops Console' };

/**
 * One customer. PII is masked unless this session holds a reveal grant
 * for this customer (POST /api/customers/reveal: permission + step-up +
 * audit). Admins can export (GDPR Art. 15) or erase (Art. 17).
 */
export default async function CustomerPage({ params, searchParams }: PageInputProps<typeof input>) {
  const ctx = await requirePage('customers.read');
  const { ops, user } = ctx;
  const customer = await getCustomer(ops.db, ops.keyring, params.id);
  if (!customer) throw new HttpError(404, 'Customer not found');
  const revealed = permissions.can(user, 'customers.reveal') && (await hasReveal(ops.kv, ctx.sessionId, customer.id));
  const v = customerView(customer, revealed);
  const orders = await ops.db.query<{ id: string; number: string; total: number; status: string; placed_at: string }>(
    sql`SELECT id, number, total, status, placed_at FROM orders WHERE customer_id = ${customer.id} ORDER BY placed_at DESC`,
  );
  const canErase = permissions.can(user, 'customers.erase');
  const f = flash(searchParams);
  const csrf = await csrfToken();
  return (
    <>
      <h1>Customer {customer.id}</h1>
      {f.message && <p role="alert">{f.message}</p>}
      {f.erased && <p role="status">Personal data erased. Orders and refunds are kept, anonymised, for accounting.</p>}
      <section className="card">
        <h2>Profile {v.masked ? <span className="pill" data-testid="pii-state">masked</span> : <span className="pill" data-testid="pii-state">revealed for 5 minutes</span>}</h2>
        <dl className="kv" data-testid="profile">
          <dt>Name</dt><dd data-field="name">{v.name}</dd>
          <dt>Email</dt><dd data-field="email">{v.email}</dd>
          <dt>Phone</dt><dd data-field="phone">{v.phone}</dd>
          <dt>Address</dt><dd data-field="address">{v.address}</dd>
          <dt>Country</dt><dd>{v.country}</dd>
          <dt>Plan</dt><dd>{v.plan}</dd>
          <dt>Customer since</dt><dd>{v.created_at.toISOString().slice(0, 10)}</dd>
        </dl>
        {v.masked && !v.erased && permissions.can(user, 'customers.reveal') && (
          <form method="post" action="/api/customers/reveal" className="inline" style={{ marginTop: '1rem' }}>
            <input type="hidden" name="_csrf" value={csrf} />
            <input type="hidden" name="id" value={customer.id} />
            <button type="submit">Reveal personal data</button>
            <span className="muted">Needs a recent authenticator code. Recorded in the audit log.</span>
          </form>
        )}
      </section>
      <section className="card">
        <h2>Orders</h2>
        <table>
          <thead><tr><th>Order</th><th>Status</th><th>Placed</th></tr></thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id}><td><a href={`/orders/${o.id}`}>{o.number}</a></td><td>{o.status}</td><td>{o.placed_at.slice(0, 10)}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
      {!v.erased && permissions.can(user, 'customers.export') && (
        <section className="card">
          <h2>Data subject request</h2>
          <form method="post" action="/api/customers/export" className="inline">
            <input type="hidden" name="_csrf" value={csrf} />
            <input type="hidden" name="id" value={customer.id} />
            <button type="submit" className="secondary">Download GDPR data (JSON)</button>
          </form>
          {canErase && (
            <div style={{ marginTop: '1rem' }}>
              {/* kit's <ConfirmAction> uses hooks and fails to render here (two Reacts in the workspace — FRICTION.md F-04); same fields, server-rendered. */}
              <form method="post" action="/api/customers/erase" className="inline">
                <input type="hidden" name="_csrf" value={csrf} />
                <input type="hidden" name={SUBMISSION_FIELD} value={randomUUID()} />
                <input type="hidden" name="id" value={customer.id} />
                <label>
                  <span>Type <strong>{ERASE_PHRASE}</strong> to confirm</span>
                  <input name={CONFIRM_FIELD} autoComplete="off" spellCheck={false} required />
                </label>
                <button type="submit" className="danger">Erase personal data</button>
              </form>
              <p className="muted">Removes name, email, phone and address. Orders and refunds stay (anonymised) for 7 years.</p>
            </div>
          )}
        </section>
      )}
    </>
  );
}
