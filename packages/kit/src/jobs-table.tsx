/**
 * Jobs dashboard view (ROADMAP-2 goal 171). Server-rendered, no client JS:
 * each Retry button is a plain form post to the `jobRetryAction` route. Leave
 * `retryAction` out for people who may see the jobs but not retry them.
 */

// The browser-safe module, not the package index (which pulls in Node-only code).
import { maskCsrfToken } from 'pledgestack-shared/pledge';
import type { DashboardJob, JobsDashboardData } from './jobs-dashboard';

export interface JobsDashboardProps {
  data: JobsDashboardData;
  /** POST target of the retry action route, e.g. `/api/jobs/retry`. Without it there are no Retry buttons. */
  retryAction?: string;
  /** Needed with `retryAction`. */
  csrfToken?: string;
  /** Formats a timestamp (default ISO, UTC). */
  formatTime?: (ms: number) => string;
}

const iso = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

function JobRows({ jobs, retry, props }: { jobs: DashboardJob[]; retry: boolean; props: JobsDashboardProps }) {
  const fmt = props.formatTime ?? iso;
  return (
    <tbody>
      {jobs.map((j) => (
        <tr key={j.id} data-job-id={j.id}>
          <td>{j.name}</td>
          <td><code>{j.id}</code></td>
          <td>{j.attempts} / {j.maxAttempts}</td>
          <td>{j.lastError ?? ''}</td>
          <td>{fmt(j.updatedAt ?? j.runAt)}</td>
          {retry && (
            <td>
              <form method="post" action={props.retryAction}>
                <input type="hidden" name="_csrf" value={maskCsrfToken(props.csrfToken ?? '')} />
                <input type="hidden" name="id" value={j.id} />
                <button type="submit" aria-label={`Retry job ${j.name} ${j.id}`}>Retry</button>
              </form>
            </td>
          )}
        </tr>
      ))}
    </tbody>
  );
}

function Section({ title, jobs, retry, empty, props }: { title: string; jobs: DashboardJob[]; retry: boolean; empty: string; props: JobsDashboardProps }) {
  const id = `jobs-${title.toLowerCase().replace(/\s+/g, '-')}`;
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {jobs.length === 0 ? <p>{empty}</p> : (
        <table>
          <thead>
            <tr>
              <th scope="col">Job</th>
              <th scope="col">Id</th>
              <th scope="col">Attempts</th>
              <th scope="col">Last error</th>
              <th scope="col">Updated</th>
              {retry && <th scope="col"><span className="visually-hidden">Actions</span></th>}
            </tr>
          </thead>
          <JobRows jobs={jobs} retry={retry} props={props} />
        </table>
      )}
    </section>
  );
}

export function JobsDashboard(props: JobsDashboardProps) {
  const { counts } = props.data;
  const retry = props.retryAction !== undefined && props.data.canRetry !== false;
  return (
    <div className="pledge-jobs">
      <dl className="pledge-jobs-counts">
        <div><dt>Pending</dt><dd>{counts.pending}</dd></div>
        <div><dt>Running</dt><dd>{counts.running}</dd></div>
        <div><dt>Retrying</dt><dd>{counts.retrying}</dd></div>
        <div><dt>Dead letters</dt><dd>{counts.failed}</dd></div>
        <div><dt>Done</dt><dd>{counts.done}</dd></div>
      </dl>
      <Section title="Dead letters" jobs={props.data.deadLetters} retry={retry} empty="No failed jobs." props={props} />
      <Section title="Retrying" jobs={props.data.retrying} retry={false} empty="Nothing is waiting for a retry." props={props} />
      <Section title="Running" jobs={props.data.running} retry={false} empty="Nothing is running." props={props} />
    </div>
  );
}
