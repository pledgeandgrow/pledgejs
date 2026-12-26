# pledgestack-rss

Generates the RSS 2.0, Atom 1.0 and JSON Feed 1.1 documents that a PledgeJS app serves.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. It ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack), which is what apps install.

## Install

Not installed on its own: it ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack).

## Usage

There is nothing to import: `pledgestack` has no subpath for these functions. List your items in `app/feed.ts`, and the server answers `/rss.xml` (also `/feed.xml`), `/atom.xml` and `/feed.json`:

```ts
// app/feed.ts: Node loads this file itself, so imports name the extension
import { posts } from './posts.ts';

export default function feed() {
  return posts.map((post) => ({
    title: post.title,
    description: post.excerpt,
    link: `/blog/${post.slug}`,
    pubDate: post.date,
  }));
}
```

```ts
// pledge.config.ts
import { defineConfig } from 'pledgestack/config';

export default defineConfig({
  siteUrl: 'https://example.com', // needed in production: without it the feeds answer 404
  feed: { title: 'My Blog', description: 'Posts about PledgeJS', language: 'en' },
});
```

`feed` takes `title`, `description`, `author` and `language`; title and description default to those of the root layout. A file of the same name in `public/` wins.

## API (inside this workspace)

- `generateRSSFeed(options)`: RSS 2.0 XML string.
- `generateAtomFeed(options)`: Atom 1.0 XML string.
- `generateJSONFeed(options)`: JSON Feed 1.1 string.
- `FeedOptions`: `title`, `description`, `link`, `items` (required), plus `feedUrl`, `author`, `language`, `copyright`, `managingEditor`, `webMaster`, `pubDate`, `lastBuildDate`, `categories`, `generator`, `docs`, `ttl`, `image`.
- `FeedItem`: `title`, `link` (required), plus `description` (plain text), `content` (HTML), `guid`, `pubDate`, `author`, `categories`, `enclosure`, `custom`.

## License

MIT
