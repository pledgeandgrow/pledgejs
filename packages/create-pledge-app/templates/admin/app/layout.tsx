import type { ReactNode } from 'react';
import { NotificationBell } from 'pledgestack/kit/react';
import { csrfToken, currentUser, notifications } from './lib/app';
import { tenantScope } from 'pledgestack/kit';

export const metadata = {
  title: 'Admin',
  description: 'Admin starter — PledgeStack',
};

const CSS = `*{margin:0;padding:0;box-sizing:border-box}:root{--bg:#f8fafc;--surface:#fff;--border:#cbd5e1;--text:#0f172a;--muted:#475569;--accent:#1d4ed8;--red:#b91c1c;--green:#15803d}body{background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,sans-serif;line-height:1.5}a{color:var(--accent)}.layout{display:flex;min-height:100vh}.sidebar{width:220px;background:var(--surface);border-right:1px solid var(--border);padding:1rem}.sidebar nav{display:flex;flex-direction:column;gap:.25rem;margin-top:1rem}.sidebar a{padding:.5rem .75rem;border-radius:6px;text-decoration:none;color:var(--text)}.sidebar a:hover{background:var(--bg)}.main{flex:1;display:flex;flex-direction:column}.topbar{display:flex;align-items:center;gap:1rem;padding:.75rem 1.5rem;background:var(--surface);border-bottom:1px solid var(--border)}.topbar .who{margin-left:auto;color:var(--muted)}main{padding:1.5rem;display:flex;flex-direction:column;gap:1.5rem}h1{font-size:1.5rem}h2{font-size:1.1rem;margin-bottom:.5rem}table{border-collapse:collapse;width:100%;background:var(--surface)}th,td{text-align:left;padding:.5rem .75rem;border-bottom:1px solid var(--border)}caption{text-align:left;font-weight:600;padding:.5rem 0}form.inline{display:flex;gap:.5rem;align-items:center}input,select,button{font:inherit;padding:.35rem .6rem;border:1px solid var(--border);border-radius:6px;background:#fff;color:var(--text)}button{background:var(--accent);color:#fff;border-color:var(--accent);cursor:pointer}label{display:flex;flex-direction:column;gap:.25rem;max-width:360px}.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:1rem}.stat{background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:1rem}.stat dd{font-size:1.75rem;font-weight:700}[role=alert]{color:var(--red)}.pledge-bell{position:relative}.pledge-bell summary{cursor:pointer;list-style:none}.pledge-bell-count{background:var(--red);color:#fff;border-radius:999px;padding:0 .4rem;font-size:.75rem;margin-left:.25rem}.pledge-bell-panel{position:absolute;right:0;top:2rem;width:320px;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:.75rem;z-index:10}.pledge-bell-panel ul{list-style:none;display:flex;flex-direction:column;gap:.5rem}figure{background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:1rem}@media(max-width:768px){.layout{flex-direction:column}.sidebar{width:auto;border-right:none;border-bottom:1px solid var(--border)}.sidebar nav{flex-direction:row;flex-wrap:wrap}}`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  const inbox = user ? await notifications.inbox({ user, tenant: tenantScope(user.tenantId) }, { limit: 10 }) : null;
  return (
    <html lang="en">
      <head>
        <style>{CSS}</style>
      </head>
      <body>
        <div className="layout">
          <aside className="sidebar">
            <strong>Admin</strong>
            <nav aria-label="Admin sections">
              <a href="/">Overview</a>
              <a href="/users">Users</a>
              <a href="/roles">Roles</a>
              <a href="/tenants">Tenants</a>
              <a href="/audit">Audit log</a>
              <a href="/jobs">Jobs</a>
              <a href="/settings">Settings</a>
            </nav>
          </aside>
          <div className="main">
            <header className="topbar">
              <span className="who">{user ? `${user.name} (${user.role})` : 'Signed out'}</span>
              {inbox && <NotificationBell items={inbox.items} unread={inbox.unread} markReadAction="/api/notifications/read" csrfToken={await csrfToken()} />}
            </header>
            {children}
          </div>
        </div>
      </body>
    </html>
  );
}
