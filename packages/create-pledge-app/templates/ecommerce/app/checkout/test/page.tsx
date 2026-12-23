import { CSRF_FIELD, HttpError } from 'pledgestack/kit';
import { FlashMessage } from '../../FlashMessage';
import { csrfToken } from '../../lib/app';
import { takeFlash } from '../../lib/flash';
import { testSession } from '../../lib/payments';

export const hydration = 'none';

export const metadata = { title: 'Test payment — ShopWave', robots: 'noindex' };

/** The payment provider's hosted page, in test mode. Your provider hosts the real one. */
export default async function TestCheckoutPage({ searchParams }: { searchParams?: Record<string, string> }) {
  const session = testSession(searchParams?.session ?? '');
  if (!session) throw new HttpError(404, 'Checkout session not found');
  const token = await csrfToken();
  return (
    <div className="container">
      <h1>Pay ShopWave</h1>
      <p role="note" className="notice success"><strong>Test mode</strong>: no real payment is taken, and no card is needed.</p>
      <FlashMessage flash={await takeFlash()} />
      <dl className="details">
        <dt>Amount</dt><dd><strong>{session.total.format('en-US')}</strong></dd>
        <dt>Email</dt><dd>{session.email}</dd>
      </dl>
      {session.status !== 'open' ? <p>This checkout is {session.status}. <a href={`/orders/${session.reference}`}>See the order</a></p> : (
        <form method="post" action="/api/checkout/test" className="inline">
          <input type="hidden" name={CSRF_FIELD} value={token} />
          <input type="hidden" name="session" value={session.id} />
          <button type="submit" className="button primary" name="outcome" value="paid">Pay</button>
          <button type="submit" className="button" name="outcome" value="expired">Cancel</button>
        </form>
      )}
    </div>
  );
}
