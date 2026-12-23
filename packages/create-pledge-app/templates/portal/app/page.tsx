import { repos, requireContext } from './lib/app';
import { ORG_NAMES, STATUS } from './lib/format';
import { permissions } from './lib/permissions';

// Server-rendered with no client JS.
export const hydration = 'none';

export const metadata = { title: 'Home — Client portal' };

/** What needs attention: the projects waiting for the client, then the next due dates. */
export default async function HomePage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'projects.read');
  const { projects } = await repos();
  const [review, active] = await Promise.all([
    projects.list(ctx.tenant, { filters: { status: 'review' }, sort: 'name', pageSize: 20 }),
    projects.list(ctx.tenant, { filters: { status: 'active' }, sort: 'name', pageSize: 20 }),
  ]);
  return (
    <>
      <h1 data-section="home">Welcome, {ORG_NAMES[ctx.user.tenantId] ?? ctx.user.tenantId}</h1>
      {([['review', review], ['active', active]] as const).map(([status, { rows, total }]) => (
        <section key={status} className="panel" aria-labelledby={status}>
          <h2 id={status}>{STATUS[status].label} ({total})</h2>
          {rows.length === 0 ? <p className="muted">Nothing here right now.</p> : (
            <ul>
              {rows.map((p) => <li key={p.id}><a href={`/projects/${p.id}`}>{p.name}</a></li>)}
              {total > rows.length && <li>and {total - rows.length} more: <a href="/projects">see all projects</a></li>}
            </ul>
          )}
        </section>
      ))}
      <p className="muted">
        You only see what belongs to your organisation. Files are checked when they are uploaded, and download links stop working after five minutes.
      </p>
    </>
  );
}
