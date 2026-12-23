import { CSRF_FIELD, loadTable, tableParams } from 'pledgestack/kit';
import { FlashMessage } from '../FlashMessage';
import { Pager, SearchForm } from '../ListTools';
import { csrfToken, requireContext, users } from '../lib/app';
import { takeFlash } from '../lib/flash';
import { grantableRoles, permissions, type Role } from '../lib/permissions';

export const hydration = 'none';

export const metadata = { title: 'Users — Admin' };

const params = tableParams(['name'] as const, { pageSize: 50 });

export default async function UsersPage({ searchParams }: { searchParams?: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'users.read');
  const state = params.parse(searchParams ?? {});
  // By name only: email is personal data, which the toolkit does not search.
  const { rows, total } = await loadTable(await users(), ctx.tenant, { ...state, format: 'html' }, { searchFields: ['name'] });
  const canManage = permissions.can(ctx.user, 'users.manage');
  const token = canManage ? await csrfToken() : '';
  return (
    <main id="main" tabIndex={-1} data-section="users">
      <h1>Users</h1>
      <FlashMessage flash={await takeFlash()} />
      <SearchForm action="/users" label="Search by name" q={state.q} />
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Users table">
        <table>
          <caption>{total === 1 ? '1 member' : `${total} members`} of this tenant</caption>
          <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={3}>{state.q ? 'Nobody found.' : 'There are no members yet.'}</td></tr>}
            {(rows as { id: string; name: string; email: string; role: Role }[]).map((u) => {
              // The roles this person may give; the route checks the same rule.
              const roles = canManage && u.id !== ctx.user.id ? grantableRoles(ctx.user.role, u.role) : [];
              return (
                <tr key={u.id} data-user={u.id}>
                  <td>{u.name}</td>
                  <td>{u.email}</td>
                  <td>
                    {roles.length > 0 ? (
                      <form method="post" action="/api/users/role" className="inline">
                        <input type="hidden" name={CSRF_FIELD} value={token} />
                        <input type="hidden" name="id" value={u.id} />
                        <select name="role" defaultValue={u.role} aria-label={`Role of ${u.name}`}>
                          {roles.map((r) => <option key={r} value={r}>{r}</option>)}
                        </select>
                        <button type="submit" className="button">Save</button>
                      </form>
                    ) : u.role}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Pager page={state.page} pageSize={state.pageSize} total={total} href={(page) => params.href('/users', { ...state, page })} />
    </main>
  );
}
