import { repos, requireContext } from '../lib/app';
import { permissions } from '../lib/permissions';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in islands.
export const hydration = 'none';

export default async function ProjectsPage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'projects.read');
  const { rows } = await (await repos()).projects.list(ctx.tenant, { sort: 'name', pageSize: 100 });
  return (
    <div className="table-container">
      <h3>Projects — {ctx.user.tenantId}</h3>
      <table className="table">
        <thead><tr><th>Project</th><th>Status</th><th>Due</th></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id}>
              <td><a href={`/projects/${p.id}`}>{p.name}</a></td>
              <td><span className={`badge ${p.status === 'done' ? 'green' : p.status === 'review' ? 'yellow' : 'blue'}`}>{p.status}</span></td>
              <td>{p.due_on ? p.due_on.toISOString().slice(0, 10) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
