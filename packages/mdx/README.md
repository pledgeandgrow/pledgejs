# pledgestack-mdx

PledgeStack plugin that passes MDX options (frontmatter, remark and rehype plugins, provider) to the PledgePack MDX transform, plus small MDX helpers (experimental, outside the core release group).

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs). Most applications only need the [`pledgestack`](https://www.npmjs.com/package/pledgestack) package, which bundles this functionality; install this package directly when composing pieces yourself.

> **Status:** experimental, outside the core release group. Published, but versioned independently of the core `pledgestack` packages and not covered by the core compatibility promise. `pledgestack/mdx` no longer re-exports it: install this package directly.

## Install

```bash
pnpm add pledgestack-mdx react
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations.

## Usage

```ts
// pledge.config.ts
import { defineConfig } from 'pledgestack';
import { mdxPlugin } from 'pledgestack-mdx';

export default defineConfig({
  plugins: [mdxPlugin({ frontmatter: true })],
});
```

```mdx
---
title: My First Post
---

# Hello World

This is **MDX** with <Callout /> support.
```

## API

- `mdxPlugin(options?)`: a `PledgePlugin`. It writes `frontmatter` (default `true`), `remarkPlugins` and `rehypePlugins` to `config.mdx`, and injects `provider` into the client bundle. `extensions` (default `['.mdx', '.md']`) is used by `isMDXFile`.
- `extractFrontmatter(source)`: returns `{ frontmatter, content }`. This is a simple parser; PledgePack does the full parse.
- `isMDXFile(path, extensions?)`: checks the file extension.
- Types: `MDXPluginOptions`, `MDXPageProps`, `MDXPageMeta`.

## Notes

`remarkPlugins` and `rehypePlugins` take effect only when PledgePack compiles the file. The JavaScript fallback pipeline does not run them. In production builds, `.mdx` routes are compiled to plain JS under `.pledge/gen/server/`.

## License

MIT
