import { fullStatus } from '../../lib/health';
import { errorResponse } from '../../lib/respond';
import { requireRequest } from '../../lib/session';

/** The health page's data as JSON, for staff with ops.read (e.g. a status dashboard). */
export async function GET(request: Request) {
  try {
    const ctx = await requireRequest(request, 'ops.read');
    const status = await fullStatus(ctx.ops);
    return Response.json(status, { status: status.checks.every((c) => c.ok) ? 200 : 503, headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(request, e);
  }
}
