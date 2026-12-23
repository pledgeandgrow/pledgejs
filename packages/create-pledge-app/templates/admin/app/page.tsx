import { loadJobsDashboard, sql, type TenantScope } from 'pledgestack/kit';
import MembersChart from './MembersChart.sprout';
import { getDb, PLATFORM, queue, requireContext, tenants } from './lib/app';
import { permissions, ROLES } from './lib/permissions';

// Server-rendered; only the chart sprout runs in the browser.
export const hydration = 'islands';

export const metadata = { title: 'Overview — Admin' };

/** How many members of this tenant have each role, counted by the database. */
async function membersByRole(tenant: TenantScope) {
  const rows = await (await getDb()).query<{ role: string; n: number | string }>(
    sql`SELECT role, COUNT(*) AS n FROM members WHERE tenant_id = ${tenant.tenantId} GROUP BY role`,
  );
  return ROLES.map((role) => ({ role, members: Number(rows.find((r) => r.role === role)?.n ?? 0) }));
}

export default async function Overview() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'users.read');
  const members = await membersByRole(ctx.tenant);
  const total = members.reduce((sum, r) => sum + r.members, 0);
  // Numbers about the whole platform: read only for the people who run it.
  const tenantCount = permissions.can(ctx.user, 'tenants.read') ? (await (await tenants()).list(PLATFORM, { pageSize: 1 })).total : null;
  const failedJobs = permissions.can(ctx.user, 'jobs.read') ? (await loadJobsDashboard(queue())).counts.failed : null;
  return (
    <main id="main" tabIndex={-1} data-section="overview">
      <h1>Overview</h1>
      <dl className="stats">
        <div><dt>Members</dt><dd><a href="/users">{total}</a></dd></div>
        {tenantCount !== null && <div><dt>Tenants</dt><dd><a href="/tenants">{tenantCount}</a></dd></div>}
        {failedJobs !== null && <div><dt>Failed jobs</dt><dd><a href="/jobs">{failedJobs}</a></dd></div>}
      </dl>
      <MembersChart
        title="Members by role"
        kind="bar"
        valueLabel="share of all members"
        format={{ style: 'percent', maximumFractionDigits: 1 }}
        series={[{ name: 'Members', points: members.map((r) => ({ x: r.role, y: total ? r.members / total : 0, label: String(r.members) })) }]}
      />
    </main>
  );
}
