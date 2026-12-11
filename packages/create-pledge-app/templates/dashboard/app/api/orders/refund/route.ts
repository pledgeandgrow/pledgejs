import { formResponse, httpErrorResponse } from '@pledgestack/kit';
import { refundOrder } from '../../../lib/actions';
import { requireContext } from '../../../lib/app';

export async function POST(request: Request) {
  try {
    const ctx = await requireContext();
    const result = await refundOrder.handleRequest(request, ctx);
    return formResponse(result, request, { redirectTo: '/orders' }) ?? Response.json({ error: result.ok ? null : result.error }, { status: result.ok ? 200 : result.status });
  } catch (e) {
    return httpErrorResponse(e);
  }
}
