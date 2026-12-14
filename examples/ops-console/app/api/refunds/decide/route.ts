import { actionCtx, decideRefundAction } from '../../../lib/actions';
import { actionResponse, errorResponse } from '../../../lib/respond';
import { requireRequest } from '../../../lib/session';

/** Approve/reject. The two-person rule is checked inside decideRefund (lib/refunds.ts). */
export async function POST(request: Request) {
  try {
    const ctx = await requireRequest(request);
    const result = await decideRefundAction.handleRequest(request, actionCtx(ctx));
    return actionResponse(request, result, { success: '/refunds?decided=1', back: '/refunds' });
  } catch (e) {
    return errorResponse(request, e);
  }
}
