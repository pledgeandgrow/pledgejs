import { actionCtx, exportCustomer } from '../../../lib/actions';
import { customerPath } from '../../../lib/paths';
import { actionResponse, errorResponse } from '../../../lib/respond';
import { requireRequest } from '../../../lib/session';

/** GDPR access export: a JSON download of everything held about the customer. */
export async function POST(request: Request) {
  try {
    const ctx = await requireRequest(request);
    const id = (await request.clone().formData().catch(() => null))?.get('id');
    const result = await exportCustomer.handleRequest(request, actionCtx(ctx));
    if (!result.ok) return actionResponse(request, result, { success: customerPath(id), back: customerPath(id) });
    return new Response(JSON.stringify(result.data, null, 2), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="customer-export-${String(id).replace(/[^A-Za-z0-9_-]/g, '')}.json"`,
        'cache-control': 'private, no-store',
      },
    });
  } catch (e) {
    return errorResponse(request, e);
  }
}
