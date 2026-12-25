import type { PageInputProps } from 'pledgestack';
import { CSRF_FIELD, defineSearchParams, sp } from 'pledgestack/kit';
import { csrfToken } from '../lib/app';
import { demoMode } from '../lib/demo';
import { formatTime, ORG_NAMES } from '../lib/format';
import { findInvite } from '../lib/invites';

// Public page (the invitee has no account yet), server-rendered with no
// client JS. Opening the link only shows the invite: accepting it is a
// CSRF-protected POST, so link scanners and previews can't use it up.
export const hydration = 'none';

// The address holds the invite's secret: never in a search engine.
export const metadata = { title: 'Your invite — Client portal', robots: 'noindex, nofollow' };

const reasons = {
  invalid: 'This invite link is not valid. It may have been withdrawn, or the link was not copied completely. Ask your contact for a new one.',
  expired: 'This invite has expired. Ask your contact to send a new one.',
  used: 'This invite has already been accepted.',
} as const;

/** Checked before the page runs: a value the schema refuses is a 400. */
export const input = { searchParams: defineSearchParams({ token: sp.string({ max: 100 }), accepted: sp.boolean() }) };

export default async function AcceptInvitePage({ searchParams }: PageInputProps<typeof input>) {
  if (searchParams.accepted) {
    return (
      <div className="panel">
        <h1>Invite accepted</h1>
        <p>You're in. Sign in to see your organisation's projects.</p>
        {demoMode() && (
          <p className="muted">This starter uses a demo sign-in: README.md says how to add real accounts.</p>
        )}
        <a href="/">Go to the portal</a>
      </div>
    );
  }
  const { token } = searchParams;
  const state = await findInvite(token);
  if (state.status !== 'valid') {
    return (
      <div className="panel">
        <h1>Invite unavailable</h1>
        <p role="alert">{reasons[state.status]}</p>
      </div>
    );
  }
  const { invite } = state;
  return (
    <div className="panel">
      <h1>Join the {ORG_NAMES[invite.tenant_id] ?? invite.tenant_id} client portal</h1>
      <p>
        This invite is for <strong>{invite.email}</strong>, as {invite.role === 'client_admin' ? 'an admin' : 'a member'}.
        It works until {formatTime(invite.expires_at)}.
      </p>
      <form method="post" action="/api/invites/accept">
        <input type="hidden" name={CSRF_FIELD} value={await csrfToken()} />
        <input type="hidden" name="token" value={token} />
        <button type="submit">Accept invite</button>
      </form>
    </div>
  );
}
