# pledgestack-sitemap

PledgeStack plugin that writes `sitemap.xml` and `robots.txt` from the app's page routes at build time, plus the generators it uses.

> Internal package of [PledgeStack](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/sitemap`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/sitemap`. Requires Node.js >= 20.

## Usage

```ts
// pledge.config.ts
import { defineConfig } from 'pledgestack';
import { sitemapPlugin } from 'pledgestack/sitemap';

export default defineConfig({
  plugins: [
    sitemapPlugin({
      siteUrl: 'https://example.com',
      exclude: ['/admin/*'],
      changefreq: 'weekly',
      priority: 0.7,
    }),
  ],
});
```

## API

- `sitemapPlugin(options)`: a `PledgePlugin`. On `buildEnd` it scans the page routes (layouts, not-found and API routes are skipped) and writes `sitemap.xml` and `robots.txt` to the output directory. It also adds `<link rel="sitemap">` to each page's `<head>`. Options: `siteUrl` (required), `exclude` (glob patterns), `changefreq` (default `'weekly'`), `priority` (default `0.7`), `routes` (per-path overrides), `lastmod` (default `true`: the date of the last git commit of the page's file, left out when git cannot tell). Prerendered dynamic pages are listed; pages with a `noindex` robots tag are not.
- `generateSitemapXML(entries)`: XML from `SitemapEntry[]` (`loc`, `lastmod`, `changefreq`, `priority`, `alternates`).
- `routesToSitemapEntries(paths, siteUrl, options?)`: turns route paths into entries.
- `generateRobotsTxt({ sitemapUrl?, allow?, disallow?, crawlDelay? })`: `robots.txt` content.

## License

MIT
