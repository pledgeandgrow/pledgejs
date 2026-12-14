import { action, formResponse, httpErrorResponse } from '@pledgestack/kit';
import { auditLog, mailer, repos, requireContext } from '../../lib/app';
import { permissions } from '../../lib/permissions';
import { Invite } from '../../lib/schema';

/** Invite a teammate into the caller's organisation only (tenant comes from the session, never the form). */
const sendInvite = action(
  { name: 'team.invite', input: Invite, permission: 'team.invite', permissions, audit: { log: auditLog } },
  async (input, ctx) => {
    const invite = await (await repos()).invites.create(ctx.tenant!, input);
    const origin = process.env.PUBLIC_URL ?? 'http://localhost:3000';
    await mailer.email('invite', input.email, { org: ctx.user?.id?.split('-')[0] ?? 'your', url: `${origin}/accept-invite?id=${invite.id}` });
    return { id: invite.id };
  },
);

export async function POST(request: Request) {
  try {
    const result = await sendInvite.handleRequest(request, await requireContext());
    return formResponse(result, request, { redirectTo: '/team' }) ?? Response.json(result, { status: result.ok ? 200 : result.status });
  } catch (e) {
    return httpErrorResponse(e);
  }
}
