import { requireContext } from '../../../lib/app';
import { formError, formReply } from '../../../lib/flash';
import { revokeInvite } from '../../../lib/invites';

/** Withdraws an invite: its link stops working at once. */
export async function POST(request: Request) {
  try {
    const result = await revokeInvite.handleRequest(request, await requireContext());
    return formReply(result, request, { to: '/team', ok: 'The invite was withdrawn. Its link no longer works.' });
  } catch (e) {
    return formError(e, request, '/team');
  }
}
