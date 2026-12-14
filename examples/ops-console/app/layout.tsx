import type { ReactNode } from 'react';
import { TENANT } from './lib/flags';
import { permissions, type Permission } from './lib/permissions';
import { csrfToken, currentContext, stepUpRemaining } from './lib/session';

export const metadata = { title: 'Ops Console' };

const CSS = `*{box-sizing:border-box}:root{--bg:#f6f7f9;--surface:#fff;--border:#c9ced6;--text:#111827;--muted:#4b5563;--accent:#1d4ed8;--red:#b91c1c;--green:#166534;--amber:#92400e}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--accent)}.shell{display:flex;min-height:100vh}.side{width:210px;background:var(--surface);border-right:1px solid var(--border);padding:1rem}
.side strong{display:block;margin-bottom:1rem}.side nav{display:flex;flex-direction:column;gap:.15rem}.side nav a{padding:.4rem .6rem;border-radius:6px;text-decoration:none;color:var(--text)}
.side nav a:hover{background:var(--bg)}.main{flex:1;min-width:0}.top{display:flex;gap:1rem;align-items:center;justify-content:flex-end;padding:.6rem 1.5rem;background:var(--surface);border-bottom:1px solid var(--border)}
.top form{margin:0}main{padding:1.5rem;display:flex;flex-direction:column;gap:1.25rem;max-width:1200px}h1{font-size:1.5rem;margin:0}h2{font-size:1.1rem;margin:0 0 .5rem}
table{border-collapse:collapse;width:100%;background:var(--surface)}th,td{text-align:left;padding:.45rem .7rem;border-bottom:1px solid var(--border);vertical-align:top}
caption{text-align:left;font-weight:600;padding:.4rem 0}.card{background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:1rem}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:1rem}.stat dd{margin:0;font-size:1.6rem;font-weight:700}.stat dt{color:var(--muted)}
input,select,textarea,button{font:inherit;padding:.35rem .6rem;border:1px solid var(--border);border-radius:6px;background:#fff;color:var(--text)}
button{background:var(--accent);border-color:var(--accent);color:#fff;cursor:pointer}button.secondary{background:#fff;color:var(--accent)}button.danger{background:var(--red);border-color:var(--red)}
form.inline{display:flex;gap:.5rem;align-items:end;flex-wrap:wrap}label{display:flex;flex-direction:column;gap:.2rem}
[role=alert]{color:var(--red);font-weight:600}[role=status]{color:var(--green);font-weight:600}.muted{color:var(--muted)}.pill{display:inline-block;padding:0 .5rem;border-radius:999px;border:1px solid var(--border);font-size:.85em}
.ok{color:var(--green)}.bad{color:var(--red)}.warn{background:#fef3c7;color:var(--amber);padding:.5rem 1.5rem;border-bottom:1px solid var(--border)}
[data-pledge-datatable] form{display:flex;gap:.5rem;margin:.5rem 0}[data-pledge-datatable] nav{display:flex;gap:1rem;padding:.5rem 0}dl.kv{display:grid;grid-template-columns:max-content 1fr;gap:.3rem 1rem;margin:0}dl.kv dt{color:var(--muted)}dl.kv dd{margin:0}
.skip{position:absolute;left:-999px}.skip:focus{left:1rem;top:1rem;background:#fff;padding:.5rem}`;

const NAV: Array<{ href: string; label: string; permission: Permission }> = [
  { href: '/', label: 'Overview', permission: 'dashboard.read' },
  { href: '/customers', label: 'Customers', permission: 'customers.read' },
  { href: '/orders', label: 'Orders', permission: 'orders.read' },
  { href: '/refunds', label: 'Refunds', permission: 'refunds.read' },
  { href: '/flags', label: 'Feature flags', permission: 'flags.read' },
  { href: '/audit', label: 'Audit log', permission: 'audit.read' },
  { href: '/system', label: 'Health', permission: 'ops.read' },
];

export default async function RootLayout({ children }: { children: ReactNode }) {
  const ctx = await currentContext();
  const banner = ctx ? await ctx.ops.flags.isEnabled('maintenance.banner', { tenant: TENANT, user: ctx.user }) : false;
  const stepUp = ctx ? stepUpRemaining(ctx) : 0;
  return (
    <html lang="en">
      <head>
        <style>{CSS}</style>
      </head>
      <body>
        <a className="skip" href="#content">Skip to content</a>
        <div className="shell">
          <aside className="side">
            <strong>Ops Console</strong>
            {ctx && (
              <nav aria-label="Sections">
                {NAV.filter((n) => permissions.can(ctx.user, n.permission)).map((n) => <a key={n.href} href={n.href}>{n.label}</a>)}
              </nav>
            )}
          </aside>
          <div className="main">
            {banner && <p className="warn" role="note">Scheduled maintenance tonight 22:00–22:30 UTC. Save your work.</p>}
            <header className="top">
              {ctx ? (
                <>
                  {stepUp > 0 && <span className="pill" title="Sensitive actions are allowed without another code until this runs out">verified · {Math.ceil(stepUp / 60)} min</span>}
                  <span data-testid="whoami">{ctx.user.name} ({ctx.user.role})</span>
                  <form method="post" action="/api/auth/logout">
                    <input type="hidden" name="_csrf" value={await csrfToken()} />
                    <button type="submit" className="secondary">Sign out</button>
                  </form>
                </>
              ) : (
                <span className="muted">Not signed in</span>
              )}
            </header>
            <main id="content">{children}</main>
          </div>
        </div>
      </body>
    </html>
  );
}
