# pledgestack-mdx

Small MDX helpers (frontmatter, file check) and a config plugin that records MDX options.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/mdx`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/mdx`. Requires Node.js >= 20.

Experimental: `pledge add` lists it as such.

## Usage

```ts
import { readFile } from 'node:fs/promises';
import { extractFrontmatter, isMDXFile } from 'pledgestack/mdx';

const file = 'content/hello.mdx';
if (isMDXFile(file)) {
  const { frontmatter, content } = extractFrontmatter(await readFile(file, 'utf-8'));
  console.log(frontmatter.title, content.length);
}
```

To load and render a folder of Markdown or MDX files, use `pledgestack/content`.

## API

- `extractFrontmatter(source)`: returns `{ frontmatter, content }`. This is a simple parser for `key: value` lines, not full YAML.
- `isMDXFile(path, extensions?)`: checks the file extension (default `['.mdx', '.md']`).
- `mdxPlugin(options?)`: a `PledgePlugin` that writes `frontmatter` (default `true`), `remarkPlugins` and `rehypePlugins` to `config.mdx`.
- Types: `MDXPluginOptions`, `MDXPageProps`, `MDXPageMeta`.

## Limits

- `app/**/page.mdx` is a page, unless a `page.tsx` or `route.ts` is beside it. `title` and `description` in its frontmatter become the page's title and description.
- PledgeJS compiles MDX with its own small compiler (`compileMDX`): Markdown and HTML. It does not run JSX components, imports, or remark and rehype plugins, and nothing reads the options in `config.mdx` or the `provider` option yet.

## License

MIT
