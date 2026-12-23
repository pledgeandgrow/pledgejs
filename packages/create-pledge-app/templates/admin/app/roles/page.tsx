import { requireContext } from '../lib/app';
import { OPERATOR_TENANT, PERMISSIONS as ALL, permissions, ROLES } from '../lib/permissions';

export const hydration = 'none';

export const metadata = { title: 'Roles — Admin' };

/** What each role may do — the same definitions the server enforces. */
export default async function RolesPage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'users.read');
  return (
    <main id="main" tabIndex={-1} data-section="roles">
      <h1>Roles</h1>
      <p className="muted">These are the rules the server enforces. Change them in <code>app/lib/permissions.ts</code>. Only admins can make someone an admin, or change the role of one.</p>
      <p className="muted">The list of tenants and the jobs belong to the whole platform: only the people who run it, the members of the tenant <code>{OPERATOR_TENANT}</code>, can open them. No role here includes that.</p>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Roles table">
        <table>
          <caption>Permissions by role</caption>
          <thead><tr><th scope="col">Permission</th>{ROLES.map((r) => <th key={r} scope="col">{r}</th>)}</tr></thead>
          <tbody>
            {ALL.map((p) => (
              <tr key={p}>
                <th scope="row">{p}</th>
                {ROLES.map((r) => <td key={r}>{permissions.can({ role: r }, p) ? 'Yes' : 'No'}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
