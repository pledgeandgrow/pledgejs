import { jobRetryAction } from 'pledgestack/kit';
import { auditLog, queue, requireContext } from '../../../lib/app';
import { formError, formReply } from '../../../lib/flash';
import { permissions } from '../../../lib/permissions';

export async function POST(request: Request) {
  try {
    const ctx = await requireContext();
    const retry = jobRetryAction({ queue: queue(), permissions, permission: 'jobs.retry', audit: auditLog, tenant: 'all' });
    const result = await retry.handleRequest(request, ctx);
    // A real app runs queue().start() in a worker; the demo processes the retried job right away.
    if (result.ok) await queue().tick();
    return formReply(result, request, { to: result.ok ? `/jobs?retried=${encodeURIComponent(result.data.id)}` : '/jobs' });
  } catch (e) {
    return formError(e, request, '/jobs');
  }
}
