import type { ReactNode } from 'react';
import './globals.css';

export const metadata = {
  title: 'My PledgeStack app',
  description: 'A new app. Change this text in app/layout.tsx.',
  openGraph: { type: 'website' },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#4f46c8',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip-link">Skip to content</a>
        <nav className="nav" aria-label="Main">
          <a href="/" className="nav-brand">My app</a>
          <div className="nav-links">
            <a href="/">Home</a>
            <a href="/features">Features</a>
            <a href="/blog">Blog</a>
          </div>
        </nav>
        <main id="main" tabIndex={-1}>{children}</main>
        <footer className="footer">
          Built with <a href="https://github.com/pledgeandgrow/pledgejs">PledgeStack</a>
        </footer>
      </body>
    </html>
  );
}
