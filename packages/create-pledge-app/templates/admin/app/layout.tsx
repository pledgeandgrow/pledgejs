import type { ReactNode } from 'react';
import './globals.css';
import { NotificationBell } from 'pledgestack/kit/react';
import { DemoBar } from './DemoBar';
import { csrfToken, currentUser, notifications } from './lib/app';
import { OPERATOR_TENANT, permissions } from './lib/permissions';
import { tenantScope } from 'pledgestack/kit';

export const metadata = {
  title: 'Admin',
  description: 'Users, roles, tenants, jobs and settings.',
};

export const viewport = { width: 'device-width', initialScale: 1 };

/** The colours of both themes; everything else is in globals.css. */
const CSS = `
:root {
  color-scheme: light dark;
  --bg: #f1f5f9;
  --surface: #ffffff;
  --surface2: #e2e8f0;
  --border: #cbd5e1;
  --control: #64748b;
  --text: #0f172a;
  --muted: #475569;
  --accent: #0369a1;
  --on-accent: #ffffff;
  --green: #166534;
  --green-bg: #dcfce7;
  --yellow: #854d0e;
  --yellow-bg: #fef9c3;
  --red: #b91c1c;
  --red-bg: #fee2e2;
  --blue: #075985;
  --blue-bg: #e0f2fe;
  --radius: 12px;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0f172a;
    --surface: #1e293b;
    --surface2: #334155;
    --border: #475569;
    --control: #94a3b8;
    --text: #f1f5f9;
    --muted: #a9b8cc;
    --accent: #38bdf8;
    --on-accent: #082f49;
    --green: #86efac;
    --green-bg: #14432a;
    --yellow: #fde047;
    --yellow-bg: #422f06;
    --red: #fca5a5;
    --red-bg: #4c1717;
    --blue: #7dd3fc;
    --blue-bg: #0c3a55;
  }
}
`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  const inbox = user ? await notifications.inbox({ user, tenant: tenantScope(user.tenantId) }, { limit: 10 }) : null;
  return (
    <html lang="en">
      <head>
        <style>{CSS}</style>
      </head>
      <body>
        <a href="#main" className="skip-link">Skip to content</a>
        <div className="layout">
          <aside className="sidebar">
            <strong>Admin</strong>
            {/* Only what this person may open. The pages check again: a hidden link is not a lock. */}
            <nav aria-label="Admin sections">
              {user && <a href="/">Overview</a>}
              {permissions.can(user, 'users.read') && <a href="/users">Users</a>}
              {permissions.can(user, 'users.read') && <a href="/roles">Roles</a>}
              {permissions.can(user, 'tenants.read') && <a href="/tenants">Tenants</a>}
              {permissions.can(user, 'audit.read') && <a href="/audit">Audit log</a>}
              {permissions.can(user, 'jobs.read') && <a href="/jobs">Jobs</a>}
              {permissions.can(user, 'settings.manage') && <a href="/settings">Settings</a>}
            </nav>
          </aside>
          <div className="main">
            <header className="topbar">
              <span className="who">{user ? `${user.name} (${user.role})` : 'Signed out'}</span>
              {user && <DemoBar role={user.tenantId === OPERATOR_TENANT ? 'operator' : user.role} />}
              {inbox && <NotificationBell items={inbox.items} unread={inbox.unread} markReadAction="/api/notifications/read" csrfToken={await csrfToken()} />}
            </header>
            {children}
          </div>
        </div>
      </body>
    </html>
  );
}
