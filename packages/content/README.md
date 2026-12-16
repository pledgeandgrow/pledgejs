# pledgestack-content

Typed content collections for PledgeStack: load Markdown/MDX files from a directory, validate their frontmatter against a small schema, and query them at build or render time (experimental, outside the core release group).

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs). Most applications only need the [`pledgestack`](https://www.npmjs.com/package/pledgestack) package, which bundles this functionality; install this package directly when composing pieces yourself.

> **Status:** (experimental, outside the core release group). Published, but versioned independently of the core `pledgestack` packages and not covered by the core compatibility promise.

## Install

```bash
pnpm add pledgestack-content
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations.

## Usage

```ts
// pledge.config.ts
import { defineConfig } from 'pledgestack';
import { contentPlugin } from 'pledgestack-content';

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
import { getCollection, query } from 'pledgestack-content';
const recent = query(getCollection('posts')).sort((a, b) => String(b.data.date).localeCompare(String(a.data.date))).limit(10).toArray();
```

## API

- `contentPlugin({ collections })` — loads collections during `buildStart`.
- `loadCollection`, `getCollection`, `getCollectionCached` (reloads only when files changed; for dev), `isCacheStale`, `getEntry`, `getAllCollectionNames`, `query(entries)` (chainable `filter` / `sort` / `skip` / `limit` / `toArray`).
- `parseFrontmatter`, `validateEntry`, `renderBody(entry)` (cached per entry), `renderMarkdown`, `compileMdx`, `registerMdxComponents`, `setBodyRenderer` (swap in a full MDX/Markdown compiler).

## Notes

The built-in Markdown/MDX renderer is a lightweight first-party compiler; use `setBodyRenderer` to plug in remark/MDX for full syntax coverage.

## License

MIT
