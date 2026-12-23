import type { Child } from 'pledgestack/html';
import './globals.css';
import { site } from './site';

export const metadata = {
  title: 'PledgeBlog — A PledgeStack Blog',
  description: site.description,
  openGraph: { type: 'website' },
  // Feed readers and browsers find the feed here. It needs `siteUrl` in pledge.config.ts.
  alternates: { types: { 'application/rss+xml': '/rss.xml' } },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#4f46c8',
};

export default function RootLayout({ children }: { children: Child }) {
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip-link">Skip to content</a>
        <nav className="nav" aria-label="Main">
          <a href="/" className="nav-brand">{site.name}</a>
          <div className="nav-links">
            <a href="/">Home</a>
            <a href="/blog">Blog</a>
            <a href="/rss.xml">RSS feed</a>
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
