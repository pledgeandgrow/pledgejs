import { actionCtx, requestRefundAction } from '../../../lib/actions';
import { orderPath } from '../../../lib/paths';
import { actionResponse, errorResponse } from '../../../lib/respond';
import { requireRequest } from '../../../lib/session';

export async function POST(request: Request) {
  try {
    const ctx = await requireRequest(request);
    const id = (await request.clone().formData().catch(() => null))?.get('order_id');
    const result = await requestRefundAction.handleRequest(request, actionCtx(ctx));
    return actionResponse(request, result, { success: '/refunds?requested=1', back: orderPath(id) });
  } catch (e) {
    return errorResponse(request, e);
  }
}
