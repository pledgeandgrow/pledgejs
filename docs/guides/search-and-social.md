# Search and social

What search engines, feed readers and social networks get from your app, and
the settings behind it.

## Set your address first

```ts
// pledge.config.ts
export default defineConfig({
  siteUrl: 'https://www.acme.com',
});
```

Crawlers ignore relative addresses, so the sitemap, feeds, canonical links and
social images need it. Without `siteUrl`, a production site has no sitemap or
feed (404), `robots.txt` names no sitemap, and `pledge build` says so. It never
falls back to `localhost`.

## Page tags

```tsx
export const metadata = {
  title: 'Spring sale',
  description: 'Everything 20% off',
  alternates: { canonical: '/sale' },
  lastModified: '2026-03-01', // the sitemap's lastmod
};
```

- `og:title`, `og:description` and the Twitter ones follow the page's title and
  description. Set `openGraph.title` to share under another one.
- Social images, `og:url` and the canonical link become absolute.
- Layout metadata applies to every page below it; the page wins. A canonical
  address is the exception: it belongs to the page or layout that names it.

A layout can frame the titles below it, name the site's languages and tell
crawlers what to do:

```tsx
export const metadata = {
  title: { template: '%s · Acme', default: 'Acme' },
  alternates: { languages: { en: '/', fr: '/fr', 'x-default': '/' } },
  robots: { maxImagePreview: 'large' },
};
```

`title: { absolute: 'Acme' }` leaves the frame out. JSON-LD of layouts and
pages is sent together, merged by `@id`.

## Social images

Put `opengraph-image.tsx` next to a page. The page gets the tags, and the image
is a 1200 by 630 PNG:

```tsx
export default function Card({ params }: { params: { slug: string } }) {
  return (
    <div style={{ display: 'flex', width: 1200, height: 630, padding: 80, background: '#101820', color: '#fff', fontSize: 72 }}>
      {params.slug}
    </div>
  );
}
```

The layout is a flexbox subset, and components are called once, without hooks.
`export const size = { width: 1200, height: 600 }` changes the size. Text uses
the fonts of the machine: a slim container image may have none, so install a
font package there.

They are drawn on request. A static export (`output: 'export'`) draws them
during the build and points the tags at the files.

They are drawn by `sharp`, which `pledgestack` installs as an optional
dependency together with libvips (LGPL-3.0-or-later, a separate shared
library). `npm install --omit=optional` leaves both out: images are then served
in their original size and cards as SVG.

## Sitemap

`/sitemap.xml` lists the pages a visitor who is not signed in can open, and the
ones `generateStaticParams()` names. Left out: `noindex` pages, pages that
redirect or answer 401, and dynamic pages nobody listed. `lastmod` appears only
where a page sets `lastModified`.

To find out, the server requests its own pages without cookies. The answers are
kept for ten minutes. A `public/sitemap.xml` replaces all of this.

`app/sitemap.ts` adds pages and details to the ones found (with
`export const only = true` it replaces them). Over 50,000 pages, `/sitemap.xml`
is an index of several files.

```ts
export default async function sitemap() {
  return [{ url: '/items/lamp', lastModified: '2026-05-01', images: ['/lamp.png'] }];
}
```

## Crawlers

`app/robots.ts` returns the rules of `/robots.txt`:

```ts
export default () => ({
  rules: [{ disallow: ['/cart'] }, { userAgent: 'BadBot', disallow: '/' }],
});
```

Previews on Vercel and Netlify answer with `X-Robots-Tag: noindex`. For a
staging server of your own, set `PLEDGE_NOINDEX=1` or `indexable: false`.

## AI crawlers and assistants

```ts
// pledge.config.ts
import { defineConfig } from 'pledgestack';

export default defineConfig({
  siteUrl: 'https://www.acme.com',
  aiCrawlers: 'no-training',
  llms: true,
});
```

- `aiCrawlers`: `'allow'` (default), `'no-training'` keeps out the crawlers that
  collect text to train models, `'block'` also those of AI search. Crawlers are
  asked, not forced.
- `llms: true` publishes `/llms.txt`, a list of the public pages with their
  descriptions, and each of them as Markdown (`/about.md`).

## Addresses that moved

```ts
// pledge.config.ts
import { defineConfig } from 'pledgestack';

export default defineConfig({
  redirects: [{ from: '/blog/:slug', to: '/news/:slug' }],
});
```

The answer is a 308 unless `status` says otherwise. Chains are joined into one
step, and a loop stops the build.

## Check the result

`pledge build && pledge start`, then `pledge seo` in another terminal. It reads
the site as a crawler does and lists broken links, missing or repeated titles,
images without a text and more. `--json` for CI, `--url` for another address.

## One address per page

`/about/` redirects to `/about` with a 308. `trailingSlash: true` turns it
around; `trailingSlash: 'ignore'` answers both, as before 0.4.

## Feeds

`app/feed.ts` returns the items for `/rss.xml`, `/atom.xml` and `/feed.json`:

```ts
// pledge.config.ts
import { defineConfig } from 'pledgestack';

export default defineConfig({
  feed: { title: 'Acme news', description: 'What is new', author: 'Acme', language: 'en' },
});
```

Title and description default to the root layout's. Items may carry the whole
text (`content`), an author and an enclosure. When `app/feed.ts` fails, the
feeds answer 503, so readers keep what they have.

## Security contact

`public/.well-known/security.txt` is published once you replace the starter's
`security@example.com` with your own contact.
