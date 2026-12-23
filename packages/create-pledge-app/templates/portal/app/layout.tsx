import type { ReactNode } from 'react';
import './globals.css';
import { DemoBar } from './DemoBar';
import { currentUser } from './lib/app';
import { ORG_NAMES, ROLE_LABEL } from './lib/format';
import { permissions } from './lib/permissions';

export const metadata = {
  title: 'Client portal',
  description: 'Projects, files and people, separate for every client.',
  openGraph: { type: 'website' },
};

export const viewport = { width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip-link">Skip to content</a>
        <div className="layout">
          <aside className="sidebar">
            <a href="/" className="sidebar-brand">Client portal</a>
            {/* Only what this role may open. The pages check again: a hidden link is not a lock. */}
            <nav className="sidebar-nav" aria-label="Main">
              <a href="/" data-section-link="home">Home</a>
              {permissions.can(user, 'projects.read') && <a href="/projects" data-section-link="projects">Projects</a>}
              {permissions.can(user, 'team.read') && <a href="/team" data-section-link="team">Team</a>}
            </nav>
          </aside>
          <div className="main">
            <header className="topbar">
              <span className="who">{user ? <>{ORG_NAMES[user.tenantId] ?? user.tenantId} · {ROLE_LABEL[user.role]}</> : 'Signed out'}</span>
              {user && <DemoBar role={user.role} tenant={user.tenantId} />}
            </header>
            <main id="main" tabIndex={-1} className="content">{children}</main>
          </div>
        </div>
      </body>
    </html>
  );
}
