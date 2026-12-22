import { CSRF_FIELD } from 'pledgestack/kit';
import { csrfToken } from '../lib/app';
import { findInvite } from '../lib/invites';

// Public page (the invitee has no account yet), server-rendered with no
// client JS. Opening the link only shows the invite: accepting it is a
// CSRF-protected POST, so link scanners and previews can't use it up.
export const hydration = 'none';

const reasons = {
  invalid: 'This invite link is not valid. Check that you copied the whole link.',
  expired: 'This invite has expired. Ask your contact to send a new one.',
  used: 'This invite has already been accepted.',
} as const;

export default async function AcceptInvitePage({ searchParams }: { searchParams?: Record<string, string> }) {
  if (searchParams?.accepted === '1') {
    return (
      <div className="table-container" style={{ padding: '1.5rem' }}>
        <h1>Invite accepted</h1>
        <p style={{ color: 'var(--muted)' }}>
          You're in. Sign in to see your organisation's projects. (This starter uses demo sign-in: run
          {' '}<code>pledge add auth</code> to create real accounts here.)
        </p>
      </div>
    );
  }
  const token = searchParams?.token ?? '';
  const state = await findInvite(token);
  if (state.status !== 'valid') {
    return (
      <div className="table-container" style={{ padding: '1.5rem' }}>
        <h1>Invite unavailable</h1>
        <p role="alert">{reasons[state.status]}</p>
      </div>
    );
  }
  const { invite } = state;
  return (
    <div className="table-container" style={{ padding: '1.5rem' }}>
      <h1>Join the {invite.tenant_id} client portal</h1>
      <p style={{ color: 'var(--muted)' }}>
        This invite is for <strong>{invite.email}</strong>, as {invite.role === 'client_admin' ? 'an admin' : 'a member'}.
        It expires on {new Date(invite.expires_at).toUTCString()}.
      </p>
      <form method="post" action="/api/invites/accept">
        <input type="hidden" name={CSRF_FIELD} value={await csrfToken()} />
        <input type="hidden" name="token" value={token} />
        <button type="submit" className="badge blue" style={{ fontSize: '1rem', padding: '.6rem 1.2rem', border: 'none', cursor: 'pointer' }}>
          Accept invite
        </button>
      </form>
    </div>
  );
}
