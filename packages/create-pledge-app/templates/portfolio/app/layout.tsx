import type { ReactNode } from 'react';
import './globals.css';
import { profile } from './content';

export const metadata = {
  title: `${profile.name} — Portfolio`,
  description: profile.tagline,
  openGraph: { type: 'website' },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#92400e',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip-link">Skip to content</a>
        <nav className="nav" aria-label="Main">
          <a href="/" className="nav-brand">{profile.name}</a>
          <div className="nav-links">
            <a href="/#projects">Projects</a>
            <a href="/#about">About</a>
            <a href="/#contact">Contact</a>
          </div>
        </nav>
        <main id="main" tabIndex={-1}>{children}</main>
        <footer className="footer">
          © {new Date().getFullYear()} {profile.name} · Built with <a href="https://github.com/pledgeandgrow/pledgejs">PledgeStack</a>
        </footer>
      </body>
    </html>
  );
}
