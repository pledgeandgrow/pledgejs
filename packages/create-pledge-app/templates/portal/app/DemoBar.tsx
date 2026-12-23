import { CSRF_FIELD } from 'pledgestack/kit';
import { csrfToken } from './lib/app';
import { demoMode } from './lib/demo';

const ROLES = [['client_admin', 'Client admin'], ['member', 'Member'], ['staff', 'Agency staff']] as const;

/** Development only: look at the app as another role. Delete it once you have real sign-in. */
export async function DemoBar({ role, tenant }: { role: string; tenant: string }) {
  if (!demoMode()) return null;
  return (
    <form method="post" action="/api/demo-session" className="demo-bar" aria-label="Demo session">
      <input type="hidden" name={CSRF_FIELD} value={await csrfToken()} />
      <label>
        <span>Demo organisation</span>
        <select name="tenant" defaultValue={tenant}>
          <option value="acme">Acme</option>
          <option value="globex">Globex</option>
        </select>
      </label>
      <label>
        <span>Demo role</span>
        <select name="role" defaultValue={role}>
          {ROLES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <button type="submit" className="button">Switch</button>
    </form>
  );
}
