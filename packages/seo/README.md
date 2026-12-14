# pledgestack-seo

SEO helpers that generate escaped HTML for meta tags, Open Graph / Twitter cards and JSON-LD structured data.

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs). Most applications only need the [`pledgestack`](https://www.npmjs.com/package/pledgestack) package, which bundles this functionality; install this package directly when composing pieces yourself.

## Install

```bash
pnpm add pledgestack-seo
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations.

## Usage

```ts
import { generateMetaTags, generateJsonLd } from 'pledgestack-seo';

const head = generateMetaTags({
  title: 'My page',
  description: 'What it is',
  canonical: 'https://example.com/page',
  ogImage: 'https://example.com/og.png',
});

const jsonLd = generateJsonLd({ '@type': 'WebSite', name: 'Example', url: 'https://example.com' });
```

## API

- `generateMetaTags(input)` — title, description, keywords, canonical, robots, author, Open Graph and Twitter tags as an HTML string (all values HTML-escaped).
- `generateSocialCards({ title, description, image?, url?, siteName?, twitterHandle?, cardType? })` — Open Graph and Twitter card tags.
- `generateJsonLd(schema)` — a JSON-LD `<script>` string for any `{ '@type', ... }` object, with `@context` set to schema.org and script-safe escaping. Types are provided for Organization, BreadcrumbList, Article, Product, FAQPage, WebSite and Person.

## License

MIT
