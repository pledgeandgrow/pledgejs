import { actionCtx, revealCustomer } from '../../../lib/actions';
import { actionResponse, errorResponse, formId } from '../../../lib/respond';
import { requireRequest } from '../../../lib/session';
import { customerPath } from '../../../lib/paths';

export async function POST(request: Request) {
  try {
    const ctx = await requireRequest(request);
    const id = await formId(request);
    const result = await revealCustomer.handleRequest(request, actionCtx(ctx));
    const path = customerPath(id);
    return actionResponse(request, result, { success: path, back: path });
  } catch (e) {
    return errorResponse(request, e);
  }
}
