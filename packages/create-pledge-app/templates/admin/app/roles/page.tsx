import { requireContext } from '../lib/app';
import { PERMISSIONS as ALL, permissions, ROLES } from '../lib/permissions';

export const hydration = 'none';

/** What each role may do — the same definitions the server enforces. */
export default async function RolesPage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'users.read');
  return (
    <main>
      <h1>Roles</h1>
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
    </main>
  );
}
