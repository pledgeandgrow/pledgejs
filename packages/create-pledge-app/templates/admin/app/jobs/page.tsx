import { loadJobsDashboard } from 'pledgestack/kit';
import { JobsDashboard } from 'pledgestack/kit/react';
import { FlashMessage } from '../FlashMessage';
import { csrfToken, queue, requireContext } from '../lib/app';
import { takeFlash } from '../lib/flash';
import { permissions } from '../lib/permissions';

export const hydration = 'none';

export const metadata = { title: 'Jobs — Admin' };

/** Retries, failures and dead letters; Retry is a plain form post (no JS). */
export default async function JobsPage({ searchParams }: { searchParams?: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'jobs.read');
  const data = await loadJobsDashboard(queue());
  return (
    <main id="main" tabIndex={-1} data-section="jobs">
      <h1>Jobs</h1>
      <FlashMessage flash={await takeFlash()} />
      {searchParams?.retried && <p role="status" className="notice success">Job {searchParams.retried} was queued again.</p>}
      {permissions.can(ctx.user, 'jobs.retry') ? (
        <div className="table-scroll jobs" tabIndex={0} role="region" aria-label="Jobs">
          <JobsDashboard data={data} retryAction="/api/jobs/retry" csrfToken={await csrfToken()} />
        </div>
      ) : (
        // JobsDashboard has a Retry button on every failed job, which this role may not use.
        <section className="panel" aria-labelledby="failed">
          <h2 id="failed">Failed jobs</h2>
          {data.deadLetters.length === 0 ? <p>No failed jobs.</p> : (
            <ul>{data.deadLetters.map((j) => <li key={j.id}>{j.name} (<code>{j.id}</code>): {j.lastError}</li>)}</ul>
          )}
          <p className="muted">Your role cannot retry jobs. Ask an admin.</p>
        </section>
      )}
    </main>
  );
}
