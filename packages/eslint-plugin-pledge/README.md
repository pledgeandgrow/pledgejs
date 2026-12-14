# pledgestack-eslint-plugin

ESLint rules for PledgeStack conventions and common security mistakes. Works with ESLint 9 flat config.

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs). Most applications only need the [`pledgestack`](https://www.npmjs.com/package/pledgestack) package, which bundles this functionality; install this package directly when composing pieces yourself.

## Install

```bash
pnpm add -D pledgestack-eslint-plugin eslint
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations.

## Usage

```js
// eslint.config.js
import pledge from 'pledgestack-eslint-plugin';

export default [
  {
    plugins: { pledge },
    rules: {
      'pledge/no-default-export-in-page': 'error',
      'pledge/no-eval': 'error',
      'pledge/no-dangerously-set-inner-html': 'warn',
    },
  },
];
```

## API

- Conventions: `no-default-export-in-page` and `no-default-export-in-layout` (despite the names, both require a default export in `page.tsx` / `layout.tsx`), `no-async-in-client-component`, `no-use-client-in-server`.
- Security: `no-eval`, `no-implied-eval`, `no-new-func`, `no-dangerously-set-inner-html`, `no-unsafe-fetch` (dynamic URLs), `no-secrets-in-client` (hard-coded secrets in client files), `require-safety-comment` (every escape hatch — `unsafeHtml`, `unsafeSql`, raw SQL, `dangerouslySetInnerHTML`, `innerHTML`, relaxed CSP, granted capabilities — needs a `// SAFETY: <reason>` comment; same findings as `pledge audit`). `no-unvalidated-input`: in handlers whose request is a `PledgeRequest` or `UntrustedRequest` (or a `defineApiRoute` handler), reading `req.params`, `req.query`, `req.url.searchParams`, `req.body`, `req.headers` or `req.cookies` — or a property inside a `req.input.*` box — without `validate()`; the same reads are type errors on `UntrustedRequest`.
- Named exports: `pledgePlugin` (same object as the default export), `findUnjustifiedEscapeHatches`, `ESCAPE_HATCH_PATTERNS`, `hasClientDirective`.

## Notes

File-name based rules normalize Windows path separators.

## License

MIT
