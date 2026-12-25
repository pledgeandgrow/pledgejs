import type { PageInputProps } from 'pledgestack';
import { redirect } from 'pledgestack/server';
import { Flash, flash } from '../lib/flash';
import { csrfToken, currentContext } from '../lib/session';

export const hydration = 'none';
export const input = { searchParams: Flash };
export const metadata = { title: 'Sign in · Ops Console' };

/** Plain HTML sign-in form: works without JavaScript, CSRF-protected, rate-limited by account lockout. */
export default async function LoginPage({ searchParams }: PageInputProps<typeof input>) {
  if (await currentContext()) redirect('/');
  const { message } = flash(searchParams);
  return (
    <section className="card" style={{ maxWidth: 420 }}>
      <h1>Sign in</h1>
      <p className="muted">Staff only. Every sign-in is recorded in the audit log.</p>
      {message && <p role="alert">{message}</p>}
      <form method="post" action="/api/auth/login" style={{ display: 'flex', flexDirection: 'column', gap: '.75rem' }}>
        <input type="hidden" name="_csrf" value={await csrfToken()} />
        <label>
          Email
          <input name="email" type="email" autoComplete="username" required maxLength={254} />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" required maxLength={200} />
        </label>
        <button type="submit">Sign in</button>
      </form>
    </section>
  );
}
