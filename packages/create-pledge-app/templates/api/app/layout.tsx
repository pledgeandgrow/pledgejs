import type { ReactNode } from 'react';
import './globals.css';

export const metadata = {
  title: 'PledgeStack API',
  description: 'A REST API with validated input, paging, filters and an OpenAPI description.',
  openGraph: { type: 'website' },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#047857',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip-link">Skip to content</a>
        <nav className="nav" aria-label="Main">
          <a href="/" className="nav-brand">PledgeAPI</a>
          <div className="nav-links">
            <a href="/">Docs</a>
            <a href="/api">API index</a>
            <a href="/api/openapi">OpenAPI</a>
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
