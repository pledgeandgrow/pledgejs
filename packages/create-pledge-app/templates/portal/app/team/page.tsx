import { CSRF_FIELD, defineSearchParams, pageParams } from 'pledgestack/kit';
import { Form } from 'pledgestack/kit/react';
import { clientIp } from 'pledgestack/server';
import { FlashMessage } from '../FlashMessage';
import { Pager } from '../Pager';
import { csrfToken, repos, requireContext } from '../lib/app';
import { demoMode } from '../lib/demo';
import { takeFlash } from '../lib/flash';
import { formatTime, ORG_NAMES, ROLE_LABEL } from '../lib/format';
import { sendInvite } from '../lib/invites';
import { permissions } from '../lib/permissions';
import { InviteInput, type InviteRow } from '../lib/schema';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in sprouts (*.sprout.tsx).
export const hydration = 'none';

export const metadata = { title: 'Team — Client portal' };

const listParams = defineSearchParams(pageParams({ pageSize: 50 }));

function inviteStatus(i: InviteRow): { label: string; color: string } {
  if (i.accepted_at) return { label: 'Accepted', color: 'green' };
  return Date.parse(i.expires_at) <= Date.now() ? { label: 'Expired', color: 'red' } : { label: 'Pending', color: 'yellow' };
}

export default async function TeamPage({ searchParams }: { searchParams?: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'team.read');
  const list = listParams.parse(searchParams ?? {});
  const { rows, total } = await (await repos()).invites.list(ctx.tenant, { ...list, sort: 'expires_at', dir: 'desc' });
  const csrf = await csrfToken();
  const flash = await takeFlash();
  const canInvite = permissions.can(ctx.user, 'team.invite');
  return (
    <>
      <h1 data-section="team">Team of {ORG_NAMES[ctx.user.tenantId] ?? ctx.user.tenantId}</h1>
      <FlashMessage flash={flash} />
      <h2>Invites</h2>
      {total === 0 ? (
        <p className="muted">No invites yet.{canInvite && ' Invite a teammate with the form below.'}</p>
      ) : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Invites table">
          <table>
            <thead>
              <tr>
                <th scope="col">Email</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Link works until</th>
                {canInvite && <th scope="col">Change</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((i) => {
                const status = inviteStatus(i);
                return (
                  <tr key={i.id}>
                    <td>{i.email}</td>
                    <td>{ROLE_LABEL[i.role ?? 'member']}</td>
                    <td><span className={`badge ${status.color}`}>{status.label}</span></td>
                    <td>{i.accepted_at ? '—' : formatTime(i.expires_at)}</td>
                    {canInvite && (
                      <td>
                        {!i.accepted_at && (
                          <form method="post" action="/api/invites/revoke">
                            <input type="hidden" name={CSRF_FIELD} value={csrf} />
                            <input type="hidden" name="id" value={i.id} />
                            <button type="submit" className="button danger" aria-label={`Withdraw the invite of ${i.email}`}>Withdraw</button>
                          </form>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager {...list} total={total} href={(page) => listParams.href('/team', { ...list, page })} />
      {demoMode() && <p className="muted">In development no email leaves this computer: read the invites in the <a href="/dev-inbox">development inbox</a>.</p>}
      {canInvite && (
        <section className="panel" aria-labelledby="invite">
          <h2 id="invite">Invite a teammate</h2>
          <p className="muted">They get a link that works once, for seven days. Inviting someone again replaces their earlier link.</p>
          <Form
            action="/api/invites"
            schema={InviteInput}
            csrfToken={csrf}
            guard={await sendInvite.issueGuard({ csrfToken: csrf, userId: ctx.user.id, ip: clientIp() })}
            errors={flash.errors}
            values={flash.values}
            redirectTo="/team"
            submitLabel="Send invite"
          />
        </section>
      )}
    </>
  );
}
