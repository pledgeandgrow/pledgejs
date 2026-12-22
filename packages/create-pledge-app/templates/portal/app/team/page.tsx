import { Form } from 'pledgestack/kit/react';
import { clientIp } from 'pledgestack/server';
import { csrfToken, repos, requireContext } from '../lib/app';
import { sendInvite } from '../lib/invites';
import { permissions } from '../lib/permissions';
import { InviteInput, type InviteRow } from '../lib/schema';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in sprouts (*.sprout.tsx).
export const hydration = 'none';

function inviteStatus(i: InviteRow): string {
  if (i.accepted_at) return 'Accepted';
  return Date.parse(i.expires_at) <= Date.now() ? 'Expired' : 'Pending';
}

export default async function TeamPage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'team.read');
  const { rows } = await (await repos()).invites.list(ctx.tenant, { pageSize: 100 });
  const csrf = await csrfToken();
  return (
    <div className="table-container" style={{ padding: '1.5rem' }}>
      <h1>Team — {ctx.user.tenantId}</h1>
      <h2>Invites</h2>
      {rows.length === 0 ? (
        <p style={{ color: 'var(--muted)' }}>No invites yet. Invite a teammate with the form below.</p>
      ) : (
        <table className="table">
          <thead><tr><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Status</th></tr></thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i.id}><td>{i.email}</td><td>{i.role}</td><td>{inviteStatus(i)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {permissions.can(ctx.user, 'team.invite') && <h2>Invite a teammate</h2>}
      {permissions.can(ctx.user, 'team.invite') && (
        <Form
          action="/api/invites"
          schema={InviteInput}
          csrfToken={csrf}
          guard={await sendInvite.issueGuard({ csrfToken: csrf, userId: ctx.user.id, ip: clientIp() })}
          redirectTo="/team"
          submitLabel="Send invite"
        />
      )}
    </div>
  );
}
