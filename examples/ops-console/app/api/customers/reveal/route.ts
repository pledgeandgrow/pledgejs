import { actionCtx, revealCustomer } from '../../../lib/actions';
import { actionResponse, errorResponse } from '../../../lib/respond';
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

/** The customer id for the redirect target (validated again by the action). */
async function formId(request: Request): Promise<string | undefined> {
  const id = (await request.clone().formData().catch(() => null))?.get('id');
  return typeof id === 'string' ? id : undefined;
}
