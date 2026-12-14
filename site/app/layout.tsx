import type { ReactNode } from 'react';
import { REPO_URL, SITE_NAME } from '../lib/site';

export const metadata = {
  title: SITE_NAME,
  description: 'Documentation for PledgeStack, the framework for apps that handle money, people and private data.',
};

/**
 * No script may run on this site: every page is prerendered HTML and the
 * policy allows only the site's own stylesheet and images.
 */
const CSP = [
  "default-src 'none'",
  "style-src 'self'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "require-trusted-types-for 'script'",
].join('; ');

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta httpEquiv="Content-Security-Policy" content={CSP} />
        <meta name="referrer" content="no-referrer" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="stylesheet" href="/site.css" />
      </head>
      <body>
        <a className="skip" href="#content">Skip to content</a>
        <header className="site-header">
          <a className="brand" href="/">PledgeStack <span>docs</span></a>
          <nav aria-label="Main">
            <ul>
              <li><a href="/tutorial">Tutorial</a></li>
              <li><a href="/security">Security</a></li>
              <li><a href="/guides">Guides</a></li>
              <li><a href="/benchmarks">Benchmarks</a></li>
              <li><a href={REPO_URL} rel="noopener noreferrer">GitHub</a></li>
            </ul>
          </nav>
        </header>
        <main id="content">{children}</main>
        <footer className="site-footer">
          <p>
            Built with PledgeStack itself: a static export under the strict security profile, no JavaScript, every
            page generated from the Markdown in the repository. A docs site is not what PledgeStack is for; this one
            exists to dogfood the build.
          </p>
        </footer>
      </body>
    </html>
  );
}
