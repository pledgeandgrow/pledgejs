// The sample posts, in one place: the list and the post pages both read them.

export interface Post {
  slug: string;
  title: string;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  excerpt: string;
  body: string;
}

export const posts: Post[] = [
  {
    slug: 'hello-pledgestack',
    title: 'Hello PledgeStack',
    date: '2026-07-17',
    excerpt: 'Why we built a React framework where the safe way is the default way.',
    body: 'Most security bugs in web apps come from the same few mistakes: a raw string reaching HTML, a redirect to a user-supplied URL, a query built by concatenation, a form without a CSRF token. PledgeStack makes the safe version the one that compiles, and turns on CSP, Trusted Types, CSRF checks and revocable sessions from the first build. You write the business logic; the framework handles the plumbing.',
  },
  {
    slug: 'safe-by-type',
    title: 'Safe by Type',
    date: '2026-07-16',
    excerpt: 'How SafeHtml, SafeUrl, sql`…` and SafePath turn whole bug classes into type errors.',
    body: 'HTML sinks accept only SafeHtml. Redirects accept only SafeUrl. Database queries accept only the sql`…` tag, so values are always parameters. File access accepts only a SafePath that stays inside its root. Request input arrives as Untrusted<T> until a schema validates it. When you really need an escape hatch, it carries a // SAFETY: comment, and npx pledge audit lists every one.',
  },
  {
    slug: 'how-builds-work',
    title: 'How a Build Works',
    date: '2026-07-15',
    excerpt: 'From pledge build to a manifest the server checks before it serves a single page.',
    body: 'npx pledge build hands your app to PledgePack, a bundler that runs as a separate process. It checks the security policy (no secrets in client code, no undeclared capabilities, CSP hashes for every script) and writes a manifest. The server validates that manifest before it serves anything, and if you set a signing key it is signed with Ed25519. npx pledge verify rebuilds from source and compares the result byte for byte.',
  },
];

export function findPost(slug: string): Post | undefined {
  return posts.find((p) => p.slug === slug);
}

/** `2026-07-17` → `July 17, 2026`, the same on every server. */
export function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' });
}
