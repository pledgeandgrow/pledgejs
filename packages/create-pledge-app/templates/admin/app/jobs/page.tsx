import { loadJobsDashboard } from '@pledgestack/kit';
import { JobsDashboard } from '@pledgestack/kit/react';
import { csrfToken, queue, requireContext } from '../lib/app';
import { permissions } from '../lib/permissions';

export const hydration = 'none';

/** Retries, failures and dead letters; Retry is a plain form post (no JS). */
export default async function JobsPage({ searchParams }: { searchParams?: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'jobs.read');
  const data = await loadJobsDashboard(queue());
  return (
    <main>
      <h1>Jobs</h1>
      {searchParams?.retried && <p role="status">Job {searchParams.retried} was queued again.</p>}
      <JobsDashboard data={data} retryAction="/api/jobs/retry" csrfToken={permissions.can(ctx.user, 'jobs.retry') ? await csrfToken() : ''} />
    </main>
  );
}
