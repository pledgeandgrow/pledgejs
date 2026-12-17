import { chartSeries } from 'pledgestack/kit/chart';
import { loadJobsDashboard } from 'pledgestack/kit';
import SignupsChart from './SignupsChart.sprout';
import { PLATFORM, queue, requireContext, tenants, users } from './lib/app';

// Server-rendered; only the chart sprout runs in the browser.
export const hydration = 'islands';

/** Loader rows → chart series (in a real app: a GROUP BY over sign-ups). */
const SIGNUPS = [
  { month: 'Jul', acme: 12, globex: 4 }, { month: 'Aug', acme: 18, globex: 7 }, { month: 'Sep', acme: 15, globex: 9 },
  { month: 'Oct', acme: 22, globex: 11 }, { month: 'Nov', acme: 27, globex: 10 }, { month: 'Dec', acme: 31, globex: 14 },
];

export default async function Overview() {
  const ctx = await requireContext();
  const [members, orgs, jobs] = await Promise.all([
    (await users()).list(ctx.tenant, { pageSize: 1 }),
    (await tenants()).list(PLATFORM, { pageSize: 1 }),
    loadJobsDashboard(queue()),
  ]);
  return (
    <main>
      <h1>Overview</h1>
      <dl className="stats">
        <div className="stat"><dt>Members</dt><dd>{members.total}</dd></div>
        <div className="stat"><dt>Tenants</dt><dd>{orgs.total}</dd></div>
        <div className="stat"><dt>Dead letters</dt><dd>{jobs.counts.failed}</dd></div>
      </dl>
      <SignupsChart
        title="Sign-ups per month"
        kind="bar"
        valueLabel="Sign-ups"
        series={[chartSeries(SIGNUPS, { name: 'Acme', x: 'month', y: 'acme' }), chartSeries(SIGNUPS, { name: 'Globex', x: 'month', y: 'globex' })]}
      />
    </main>
  );
}
