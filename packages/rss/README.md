# pledgestack-rss

Generates RSS 2.0, Atom 1.0 and JSON Feed 1.1 documents for PledgeStack apps.

> Internal package of [PledgeStack](https://github.com/pledgeandgrow/pledgejs), not published to npm. It ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack), which is what apps install.

## Install

Not installed on its own: it ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack).

## Usage

```ts
// app/feed.xml/route.ts
import { generateRSSFeed } from 'pledgestack-rss';
import { posts } from '../../lib/posts';

export function GET() {
  const xml = generateRSSFeed({
    title: 'My Blog',
    description: 'Posts about PledgeStack',
    link: 'https://example.com',
    items: posts.map((post) => ({
      title: post.title,
      description: post.excerpt,
      link: `https://example.com/blog/${post.slug}`,
      pubDate: post.date,
    })),
  });

  return new Response(xml, {
    headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' },
  });
}
```

## API

- `generateRSSFeed(options)`: RSS 2.0 XML string.
- `generateAtomFeed(options)`: Atom 1.0 XML string.
- `generateJSONFeed(options)`: JSON Feed 1.1 string.
- `FeedOptions`: `title`, `description`, `link`, `items` (required), plus `language`, `copyright`, `managingEditor`, `webMaster`, `pubDate`, `lastBuildDate`, `categories`, `generator`, `docs`, `ttl`, `image`.
- `FeedItem`: `title`, `link` (required), plus `description`, `guid`, `pubDate`, `author`, `categories`, `enclosure`, `custom`.

## License

MIT
