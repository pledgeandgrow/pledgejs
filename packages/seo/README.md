# pledgestack-seo

SEO helpers that generate escaped HTML for meta tags, Open Graph / Twitter cards and JSON-LD structured data.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/seo`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/seo`. Requires Node.js >= 20.

## Usage

```ts
import { generateMetaTags, generateJsonLd } from 'pledgestack/seo';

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
- Schema builders for `generateJsonLd`: `organizationSchema`, `breadcrumbSchema`, `articleSchema`, `productSchema`, `faqSchema`, `websiteSchema`, `softwareSchema`, `eventSchema`, `courseSchema`, `videoSchema`, `jobPostingSchema`, `localBusinessSchema`, `reviewSchema`, `howToSchema`, `datasetSchema`.
- `checkStructuredData(data)` — returns the problems it finds in structured data, as a list of strings.

## License

MIT
