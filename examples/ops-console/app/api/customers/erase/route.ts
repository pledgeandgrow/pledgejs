import { actionCtx, eraseCustomerAction } from '../../../lib/actions';
import { customerPath } from '../../../lib/paths';
import { actionResponse, errorResponse } from '../../../lib/respond';
import { requireRequest } from '../../../lib/session';

/** GDPR erasure: typed confirmation, step-up, admin only. */
export async function POST(request: Request) {
  try {
    const ctx = await requireRequest(request);
    const id = (await request.clone().formData().catch(() => null))?.get('id');
    const result = await eraseCustomerAction.handleRequest(request, actionCtx(ctx));
    const path = customerPath(id);
    return actionResponse(request, result, { success: `${path}?erased=1` as `/${string}`, back: path });
  } catch (e) {
    return errorResponse(request, e);
  }
}
