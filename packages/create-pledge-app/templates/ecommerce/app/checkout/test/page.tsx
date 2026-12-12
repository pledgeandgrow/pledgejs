import { HttpError } from '@pledgestack/kit';
import { csrfToken } from '../../lib/app';
import { testSession } from '../../lib/payments';

export const hydration = 'none';

/** The payment provider's hosted page, in test mode. Your provider hosts the real one. */
export default async function TestCheckoutPage({ searchParams }: { searchParams?: Record<string, string> }) {
  const session = testSession(searchParams?.session ?? '');
  if (!session) throw new HttpError(404, 'Checkout session not found');
  const token = await csrfToken();
  return (
    <div className="container">
      <p role="note"><strong>Test mode</strong> — no real payment is taken.</p>
      <h2 className="section-title">Pay ShopWave</h2>
      <p>Amount: <strong>{session.total.format('en-US')}</strong></p>
      <p>Email: {session.email}</p>
      {session.status !== 'open' ? <p>This checkout is {session.status}.</p> : (
        <form method="post" action="/api/checkout/test">
          <input type="hidden" name="_csrf" value={token} />
          <input type="hidden" name="session" value={session.id} />
          <label>Card number <input name="card" defaultValue="4242 4242 4242 4242" readOnly /></label>
          <button className="filter active" name="outcome" value="paid">Pay</button>
          <button className="filter" name="outcome" value="expired">Cancel</button>
        </form>
      )}
    </div>
  );
}
