import type { PageInputProps } from 'pledgestack';
import { Flash, flash } from '../lib/flash';
import { safePath } from '../lib/respond';
import { csrfToken, requirePage } from '../lib/session';

export const hydration = 'none';
export const input = { searchParams: Flash };
export const metadata = { title: 'Confirm it is you · Ops Console' };

/** Asked for before sensitive actions: a TOTP code proves a recent second factor (5 minutes). */
export default async function StepUpPage({ searchParams }: PageInputProps<typeof input>) {
  const ctx = await requirePage();
  const f = flash(searchParams);
  const next = safePath(f.next, '/');
  return (
    <section className="card" style={{ maxWidth: 460 }}>
      <h1>Confirm it is you</h1>
      <p className="muted">
        {ctx.user.name}, the next step touches personal data or money. Enter the 6-digit code from your authenticator app.
      </p>
      {f.message && <p role="alert">{f.message}</p>}
      <form method="post" action={`/api/auth/step-up?next=${encodeURIComponent(next)}`} className="inline">
        <input type="hidden" name="_csrf" value={await csrfToken()} />
        <label>
          Authenticator code
          <input name="code" inputMode="numeric" pattern="\d{6}" autoComplete="one-time-code" required maxLength={6} />
        </label>
        <button type="submit">Verify</button>
      </form>
    </section>
  );
}
