import type { PageInputProps } from 'pledgestack';
import { CSRF_FIELD, defineSearchParams, sp } from 'pledgestack/kit';
import { FlashMessage } from '../FlashMessage';
import { csrfToken, FLAGS, flags, requireContext, settings } from '../lib/app';
import { takeFlash } from '../lib/flash';
import { permissions } from '../lib/permissions';

export const hydration = 'none';

export const metadata = { title: 'Settings — Admin' };

/** Checked before the page runs: a value the schema refuses is a 400. */
export const input = { searchParams: defineSearchParams({ saved: sp.boolean() }) };

export default async function SettingsPage({ searchParams }: PageInputProps<typeof input>) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'settings.manage');
  const { rows } = await (await settings()).list(ctx.tenant, { pageSize: 1 });
  const s = rows[0];
  const enabled = await flags.clientFlags(ctx);
  const flash = await takeFlash();
  const fields = [
    { name: 'org_name', label: 'Organisation name', type: 'text', value: s?.org_name },
    { name: 'support_email', label: 'Support email', type: 'email', value: s?.support_email },
  ] as const;
  return (
    <main id="main" tabIndex={-1} data-section="settings">
      <h1>Settings</h1>
      <FlashMessage flash={flash} />
      {searchParams.saved && !flash.error && <p role="status" className="notice success">Settings saved.</p>}
      <form method="post" action="/api/settings" className="panel">
        <input type="hidden" name={CSRF_FIELD} value={await csrfToken()} />
        {fields.map((f) => {
          const error = flash.errors?.[f.name];
          return (
            <div key={f.name} className="field">
              <label htmlFor={f.name}>{f.label}</label>
              <input
                id={f.name} name={f.name} type={f.type} required maxLength={120}
                defaultValue={String(flash.values?.[f.name] ?? f.value ?? '')}
                aria-invalid={error ? true : undefined} aria-describedby={error ? `${f.name}-error` : undefined}
              />
              {error && <span role="alert" id={`${f.name}-error`}>{error}</span>}
            </div>
          );
        })}
        <div className="check">
          <input id="require_mfa" type="checkbox" name="require_mfa" defaultChecked={s?.require_mfa ?? false} aria-describedby="require_mfa-help" />
          <label htmlFor="require_mfa">Require two-factor sign-in</label>
          <span id="require_mfa-help" className="muted">Saved for your sign-in code to enforce. The demo session has no sign-in, so it has no effect yet.</span>
        </div>
        <fieldset>
          <legend>Features for this tenant</legend>
          {flags.names.map((name) => (
            <div key={name} className="check">
              <input id={name} type="checkbox" name={`flag:${name}`} defaultChecked={enabled.includes(name)} aria-describedby={`${name}-help`} />
              <label htmlFor={name}>{name}</label>
              <span id={`${name}-help`} className="muted">{FLAGS[name].description}</span>
            </div>
          ))}
        </fieldset>
        <button type="submit">Save settings</button>
      </form>
    </main>
  );
}
