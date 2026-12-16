import { formResponse, httpErrorResponse } from 'pledgestack/kit';
import { clientIp } from 'pledgestack/server';
import { requireContext } from '../../lib/app';
import { sendInvite } from '../../lib/invites';

export async function POST(request: Request) {
  try {
    const result = await sendInvite.handleRequest(request, { ...(await requireContext()), ip: clientIp() });
    return formResponse(result, request, { redirectTo: '/team' }) ?? Response.json(result, { status: result.ok ? 200 : result.status });
  } catch (e) {
    return httpErrorResponse(e);
  }
}
