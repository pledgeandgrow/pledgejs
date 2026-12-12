import { csrfToken, flags, requireContext, settings } from '../lib/app';
import { permissions } from '../lib/permissions';

export const hydration = 'none';

export default async function SettingsPage({ searchParams }: { searchParams?: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'settings.manage');
  const { rows } = await (await settings()).list(ctx.tenant, { pageSize: 1 });
  const s = rows[0];
  const enabled = await flags.clientFlags(ctx);
  const token = await csrfToken();
  return (
    <main>
      <h1>Settings</h1>
      {searchParams?.saved === '1' && <p role="status">Settings saved.</p>}
      {searchParams?.error === '1' && <p role="alert">Check the highlighted fields and try again.</p>}
      <form method="post" action="/api/settings">
        <input type="hidden" name="_csrf" value={token} />
        <label>Organisation name <input name="org_name" required maxLength={120} defaultValue={s?.org_name ?? ''} /></label>
        <label>Support email <input name="support_email" type="email" required defaultValue={s?.support_email ?? ''} /></label>
        <label style={{ flexDirection: 'row', alignItems: 'center' }}>
          <input type="checkbox" name="require_mfa" defaultChecked={s?.require_mfa ?? false} /> Require two-factor sign-in
        </label>
        <fieldset>
          <legend>Features for this tenant</legend>
          {flags.names.map((name) => (
            <label key={name} style={{ flexDirection: 'row', alignItems: 'center' }}>
              <input type="checkbox" name={`flag:${name}`} defaultChecked={enabled.includes(name)} /> {name}
            </label>
          ))}
        </fieldset>
        <button type="submit">Save settings</button>
      </form>
    </main>
  );
}
