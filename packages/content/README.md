# pledgestack-content

Typed content collections for PledgeJS: load Markdown/MDX files from a directory, validate their frontmatter against a small schema, and query them at build or render time.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/content`.

Experimental: `pledge add` lists it as such, and the API may change.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/content`. Requires Node.js >= 20.

## Usage

```ts
// pledge.config.ts
import { defineConfig } from 'pledgestack/config';
import { contentPlugin } from 'pledgestack/content';

export default defineConfig({
  plugins: [
    contentPlugin({
      collections: {
        posts: { directory: 'content/posts', schema: { title: 'string', date: 'date', draft: 'boolean?' } },
      },
    }),
  ],
});

// app/blog/page.tsx
import { getCollection, query } from 'pledgestack/content';
const recent = query(getCollection<{ title: 'string'; date: 'date' }>('posts'))
  .sort((a, b) => b.data.date.getTime() - a.data.date.getTime())
  .limit(10)
  .toArray();
```

## API

- `contentPlugin({ collections })` — loads collections during `buildStart`. A collection has `directory`, `schema`, `extensions` (default `['.md', '.mdx']`) and `recursive` (default `true`). Field types are `string`, `number`, `boolean`, `date`, `array` and `object`; add `?` for an optional field. A file whose frontmatter does not fit is skipped with a warning.
- `loadCollection`, `getCollection`, `getCollectionCached(name, rootDir)` (reloads only when files changed; for dev), `isCacheStale`, `getEntry`, `getAllCollectionNames`, `query(entries)` (chainable `filter` / `sort` / `skip` / `limit` / `toArray`).
- `parseFrontmatter`, `validateEntry`, `renderBody(entry)` (cached per entry), `renderMarkdown`, `compileMdx`, `registerMdxComponents` (components are functions that return HTML strings), `setBodyRenderer` (swap in a full MDX/Markdown compiler).

## Notes

The built-in Markdown/MDX renderer is a lightweight first-party compiler; use `setBodyRenderer` to plug in remark/MDX for full syntax coverage.

## License

MIT
