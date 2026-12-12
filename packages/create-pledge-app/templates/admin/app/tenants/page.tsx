import { csrfToken, PLATFORM, requireContext, tenants } from '../lib/app';
import { permissions } from '../lib/permissions';

export const hydration = 'none';

export default async function TenantsPage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'tenants.read');
  const { rows } = await (await tenants()).list(PLATFORM, { sort: 'name', pageSize: 200 });
  const canManage = permissions.can(ctx.user, 'tenants.manage');
  return (
    <main>
      <h1>Tenants</h1>
      <table>
        <caption>Customer organisations</caption>
        <thead><tr><th scope="col">Name</th><th scope="col">Plan</th></tr></thead>
        <tbody>{rows.map((t) => <tr key={t.id}><td>{t.name}</td><td>{t.plan}</td></tr>)}</tbody>
      </table>
      {canManage && (
        <form method="post" action="/api/tenants">
          <h2>New tenant</h2>
          <input type="hidden" name="_csrf" value={await csrfToken()} />
          <label>Name <input name="name" required maxLength={120} /></label>
          <label>Plan
            <select name="plan" defaultValue="free"><option value="free">free</option><option value="pro">pro</option><option value="enterprise">enterprise</option></select>
          </label>
          <button type="submit">Create tenant</button>
        </form>
      )}
    </main>
  );
}
