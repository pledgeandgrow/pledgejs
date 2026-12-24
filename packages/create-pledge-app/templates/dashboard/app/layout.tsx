import type { ReactNode } from 'react';
import './globals.css';
import { DemoBar } from './DemoBar';
import { accountNames } from './lib/accounts';
import { currentUser } from './lib/app';
import { permissions } from './lib/permissions';

export const metadata = {
  title: 'Dashboard',
  description: 'Orders, refunds and an audit log for your team.',
  openGraph: { type: 'website' },
};

export const viewport = { width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  const name = user && ((await accountNames(user.tenantId, [user.id])).get(user.id) ?? user.id);
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip-link">Skip to content</a>
        <div className="layout">
          <aside className="sidebar">
            <a href="/" className="sidebar-brand">Dashboard</a>
            {/* Only what this role may open. The pages check again: a hidden link is not a lock. */}
            <nav className="sidebar-nav" aria-label="Main">
              {permissions.can(user, 'orders.read') && <a href="/" data-section-link="overview">Overview</a>}
              {permissions.can(user, 'orders.read') && <a href="/orders" data-section-link="orders">Orders</a>}
              {permissions.can(user, 'audit.read') && <a href="/audit" data-section-link="audit">Audit log</a>}
            </nav>
          </aside>
          <div className="main">
            <header className="topbar">
              <span className="who">{user ? <>Signed in as {name}</> : 'Signed out'}</span>
              {user && <DemoBar role={user.role} />}
            </header>
            <main id="main" tabIndex={-1} className="content">{children}</main>
          </div>
        </div>
      </body>
    </html>
  );
}
