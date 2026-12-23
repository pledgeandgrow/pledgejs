// Every post, in one place: the list page and the post pages both read it.
// Replace these with your own (or load them from Markdown files at build
// time: `generateStaticParams` pre-renders whatever this returns).

export interface Post {
  slug: string;
  title: string;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  excerpt: string;
  body: string[];
}

export const posts: Post[] = [
  {
    slug: 'hello-pledgestack',
    title: 'Hello PledgeStack',
    date: '2026-07-17',
    excerpt: 'Why we built a TypeScript framework where the safe way is the default way.',
    body: [
      'PledgeStack is a full-stack TypeScript framework for apps with a login, where the safe way to write code is the default way.',
      'HTML takes only SafeHtml, redirects only SafeUrl and queries only sql`…`. CSP, Trusted Types and CSRF checks are on from the first build.',
      'This post was pre-rendered when `pledge build` ran, not when you requested it, and the page ships no JavaScript except the share button.',
    ],
  },
  {
    slug: 'static-generation',
    title: 'Static generation',
    date: '2026-07-15',
    excerpt: 'How PledgeStack pre-renders pages at build time for instant loads.',
    body: [
      'Use `generateStaticParams` to tell PledgeStack which dynamic routes to pre-render.',
      'This page returns every post slug from `generateStaticParams`, and PledgeStack renders each one to a static HTML file at build time.',
      'Readers get finished HTML: no rendering on request and no client-side framework to download first.',
    ],
  },
  {
    slug: 'dynamic-routes',
    title: 'Dynamic routes and metadata',
    date: '2026-07-12',
    excerpt: 'Using [slug] params and generateMetadata for per-post SEO.',
    body: [
      'Dynamic routes use `[slug]` in the file path. PledgeStack passes the slug to your page as `params`.',
      'Use `generateMetadata` to set per-page metadata: title, description and OpenGraph tags. This page generates its own.',
      'Together with `generateStaticParams` you get fully static posts with their own metadata.',
    ],
  },
];

export function findPost(slug: string): Post | undefined {
  return posts.find((p) => p.slug === slug);
}

export function newestFirst(): Post[] {
  return [...posts].sort((a, b) => b.date.localeCompare(a.date));
}

/** The posts before and after this one. */
export function neighbours(slug: string): { newer?: Post; older?: Post } {
  const all = newestFirst();
  const at = all.findIndex((p) => p.slug === slug);
  return { newer: all[at - 1], older: all[at + 1] };
}

/** `2026-07-17` → `July 17, 2026` (fixed locale and time zone: the same at build time everywhere). */
export function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
