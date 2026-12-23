import { clientIp } from 'pledgestack/server';
import { requireContext } from '../../lib/app';
import { formError, formReply } from '../../lib/flash';
import { sendInvite, type InviteContext } from '../../lib/invites';

export async function POST(request: Request) {
  try {
    const ctx: InviteContext = { ...(await requireContext()), ip: clientIp(), origin: new URL(request.url).origin };
    const result = await sendInvite.handleRequest(request, ctx);
    return formReply(result, request, { to: '/team', ok: 'The invite was sent.' });
  } catch (e) {
    return formError(e, request, '/team');
  }
}
