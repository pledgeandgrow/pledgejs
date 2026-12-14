import type { ReactNode } from 'react';
import { NAV, PAGES } from './generated/content';
import type { SitePage } from './content-types';
import { Blocks } from './markdown';

export const REPO_URL = 'https://github.com/pledgeandgrow/pledgejs';
export const SITE_NAME = 'PledgeStack docs';

/** The page generated from Markdown for a route; a missing one fails the build. */
export function pageFor(route: string): SitePage {
  const page = PAGES.find((p) => p.route === route);
  if (!page) throw new Error(`docs site: no page for ${route} (see site/scripts/gen-content.mjs)`);
  return page;
}

/** Routes under a prefix, as `generateStaticParams` wants them: `/guides/x` → `{ slug: 'x' }`. */
export function slugsUnder(prefix: string): Array<{ slug: string }> {
  return PAGES.filter((p) => p.route.startsWith(`${prefix}/`)).map((p) => ({ slug: p.route.slice(prefix.length + 1) }));
}

/**
 * The `slug` param. Pages get `{ params }`; the static export hands
 * `generateMetadata` the params object itself, so accept both shapes.
 */
export function slugOf(props: unknown): string {
  const p = props as { params?: { slug?: unknown }; slug?: unknown } | undefined;
  const slug = p?.params?.slug ?? p?.slug;
  if (typeof slug !== 'string') throw new Error('docs site: route rendered without a slug param');
  return slug;
}

export function metadataFor(route: string) {
  const page = pageFor(route);
  return { title: `${page.title} · ${SITE_NAME}`, description: `${page.title}. From ${page.source} in the PledgeStack repository.` };
}

function Sidebar({ current }: { current: string }) {
  return (
    <nav className="sidebar" aria-label="Documentation">
      {NAV.map((section) => (
        <section key={section.section}>
          <h2>{section.section}</h2>
          <ul>
            {section.items.map((item) => (
              <li key={item.route}>
                <a href={item.route} aria-current={item.route === current ? 'page' : undefined}>{item.title}</a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

function Toc({ page }: { page: SitePage }) {
  if (page.toc.length < 2) return null;
  return (
    <nav className="toc" aria-label="On this page">
      <h2>On this page</h2>
      <ul>
        {page.toc.map((entry) => (
          <li key={entry.id} className={entry.depth === 3 ? 'toc-sub' : undefined}>
            <a href={`#${entry.id}`}>{entry.text}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** One documentation page: sidebar, the Markdown, its table of contents. */
export function DocPage({ route }: { route: string }): ReactNode {
  const page = pageFor(route);
  return (
    <div className="doc">
      <Sidebar current={route} />
      <article className="prose">
        <Blocks blocks={page.blocks} />
        <p className="source">
          Source: <a href={`${REPO_URL}/blob/main/${page.source}`} rel="noopener noreferrer"><code>{page.source}</code></a>
          {' '}(this page is generated from it; edit the Markdown, not the site).
        </p>
      </article>
      <Toc page={page} />
    </div>
  );
}
