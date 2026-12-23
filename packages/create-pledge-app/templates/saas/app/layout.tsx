import type { ReactNode } from 'react';
import './globals.css';
import { product } from './content';

export const metadata = {
  title: 'Planwise — the shared work calendar',
  description: 'Planwise shows who works on what this week. A sample landing page: change its texts in app/content.ts.',
  openGraph: { type: 'website' },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#4338ca',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip-link">Skip to content</a>
        <nav className="nav" aria-label="Main">
          <a href="/" className="nav-brand">{product.name}</a>
          <div className="nav-links">
            <a href="/#features">Features</a>
            <a href="/#pricing">Pricing</a>
            <a href="/#questions">Questions</a>
          </div>
        </nav>
        <main id="main" tabIndex={-1}>{children}</main>
        <footer className="footer">
          © {new Date().getFullYear()} {product.name} · <a href={`mailto:${product.email}`}>Contact</a> · Built with <a href="https://github.com/pledgeandgrow/pledgejs">PledgeStack</a>
        </footer>
      </body>
    </html>
  );
}
