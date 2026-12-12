import { formResponse, httpErrorResponse, jobRetryAction } from '@pledgestack/kit';
import { auditLog, queue, requireContext, seeOther } from '../../../lib/app';
import { permissions } from '../../../lib/permissions';

export async function POST(request: Request) {
  try {
    const ctx = await requireContext();
    const retry = jobRetryAction({ queue: queue(), permissions, permission: 'jobs.retry', audit: auditLog });
    const result = await retry.handleRequest(request, ctx);
    if (!result.ok) return formResponse(result, request, { redirectTo: '/jobs' }) ?? seeOther(request, '/jobs?error=1');
    // A real app runs queue().start() in a worker; the demo processes the retried job right away.
    await queue().tick();
    return formResponse(result, request, { redirectTo: `/jobs?retried=${encodeURIComponent(result.data.id)}` }) ?? seeOther(request, '/jobs');
  } catch (e) {
    return httpErrorResponse(e);
  }
}
