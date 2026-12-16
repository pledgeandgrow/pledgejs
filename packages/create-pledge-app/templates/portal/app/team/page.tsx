import { Form } from 'pledgestack/kit/react';
import { clientIp } from 'pledgestack/server';
import { csrfToken, repos, requireContext } from '../lib/app';
import { sendInvite } from '../lib/invites';
import { permissions } from '../lib/permissions';
import { Invite } from '../lib/schema';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in islands.
export const hydration = 'none';

export default async function TeamPage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'team.read');
  const { rows } = await (await repos()).invites.list(ctx.tenant, { pageSize: 100 });
  const csrf = await csrfToken();
  return (
    <div className="table-container" style={{ padding: '1.5rem' }}>
      <h3>Team — {ctx.user.tenantId}</h3>
      <ul>{rows.map((i) => <li key={i.id}>{i.email} ({i.role}) — invited</li>)}</ul>
      {permissions.can(ctx.user, 'team.invite') && (
        <Form
          action="/api/invites"
          schema={Invite}
          csrfToken={csrf}
          guard={await sendInvite.issueGuard({ csrfToken: csrf, userId: ctx.user.id, ip: clientIp() })}
          redirectTo="/team"
          submitLabel="Send invite"
        />
      )}
    </div>
  );
}
