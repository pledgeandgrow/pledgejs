import { actionCtx, setFlagAction } from '../../lib/actions';
import { actionResponse, errorResponse } from '../../lib/respond';
import { requireRequest } from '../../lib/session';

export async function POST(request: Request) {
  try {
    const ctx = await requireRequest(request);
    const result = await setFlagAction.handleRequest(request, actionCtx(ctx));
    return actionResponse(request, result, { success: '/flags?saved=1', back: '/flags' });
  } catch (e) {
    return errorResponse(request, e);
  }
}
