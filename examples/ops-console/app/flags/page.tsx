import type { PageInputProps } from 'pledgestack';
import { FLAG_DEFINITIONS, TENANT, type FlagName } from '../lib/flags';
import { Flash, flash } from '../lib/flash';
import { permissions } from '../lib/permissions';
import { csrfToken, requirePage } from '../lib/session';

export const hydration = 'none';
export const input = { searchParams: Flash };
export const metadata = { title: 'Feature flags · Ops Console' };

/** Feature flags, evaluated on the server. Changing one needs flags.manage + step-up and is audited. */
export default async function FlagsPage({ searchParams }: PageInputProps<typeof input>) {
  const { ops, user } = await requirePage('flags.read');
  const names = Object.keys(FLAG_DEFINITIONS) as FlagName[];
  const states = await Promise.all(names.map(async (n) => [n, await ops.flags.isEnabled(n, { tenant: TENANT })] as const));
  const canManage = permissions.can(user, 'flags.manage');
  const f = flash(searchParams);
  const csrf = await csrfToken();
  return (
    <>
      <h1>Feature flags</h1>
      {f.message && <p role="alert">{f.message}</p>}
      {f.saved && <p role="status">Saved.</p>}
      <table>
        <thead><tr><th>Flag</th><th>What it does</th><th>State</th>{canManage && <th>Change</th>}</tr></thead>
        <tbody>
          {states.map(([name, on]) => (
            <tr key={name} data-flag={name}>
              <td><code>{name}</code></td>
              <td>{FLAG_DEFINITIONS[name].description}</td>
              <td className={on ? 'ok' : 'muted'}>{on ? 'on' : 'off'}</td>
              {canManage && (
                <td>
                  <form method="post" action="/api/flags" className="inline">
                    <input type="hidden" name="_csrf" value={csrf} />
                    <input type="hidden" name="flag" value={name} />
                    <input type="hidden" name="enabled" value={on ? 'off' : 'on'} />
                    <button type="submit" className="secondary">Turn {on ? 'off' : 'on'}</button>
                  </form>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
