import { csrfToken, requireContext, users } from '../lib/app';
import { permissions, ROLES } from '../lib/permissions';

export const hydration = 'none';

export default async function UsersPage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'users.read');
  const { rows } = await (await users()).list(ctx.tenant, { sort: 'name', pageSize: 200 });
  const canManage = permissions.can(ctx.user, 'users.manage');
  const token = canManage ? await csrfToken() : '';
  return (
    <main>
      <h1>Users</h1>
      <table>
        <caption>Members of this tenant</caption>
        <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th></tr></thead>
        <tbody>
          {rows.map((u) => (
            <tr key={u.id} data-user={u.id}>
              <td>{u.name}</td>
              <td>{u.email}</td>
              <td>
                {canManage && u.id !== ctx.user.id ? (
                  <form method="post" action="/api/users/role" className="inline">
                    <input type="hidden" name="_csrf" value={token} />
                    <input type="hidden" name="id" value={u.id} />
                    <select name="role" defaultValue={u.role} aria-label={`Role of ${u.name}`}>
                      {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                    </select>
                    <button type="submit">Save</button>
                  </form>
                ) : u.role}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
