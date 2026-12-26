# pledgestack-eslint-plugin

ESLint rules for PledgeJS conventions and common security mistakes. Works with ESLint 9 flat config.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/eslint-plugin`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/eslint-plugin`. Requires Node.js >= 20.

## Usage

```js
// eslint.config.mjs
import parser from '@typescript-eslint/parser';
import pledge from 'pledgestack/eslint-plugin';

export default [
  { ignores: ['.pledge/**'] },
  { files: ['**/*.{ts,tsx}'], languageOptions: { parser } },
  ...pledge.configs.recommended,
  // Add or change single rules:
  { files: ['**/*.{ts,tsx}'], rules: { 'pledge/require-safety-comment': 'error' } },
];
```

`eslint` (9 or later) and `@typescript-eslint/parser` are installed in the app.

`pledge.configs.recommended` turns these on as errors: `no-unvalidated-input`, `no-use-client-in-server`, `no-eval`, `no-implied-eval`, `no-new-func`, `no-dangerously-set-inner-html` and `no-secrets-in-client`.

## API

- Conventions: `no-default-export-in-page` and `no-default-export-in-layout` (despite the names, both require a default export in `page.tsx` / `layout.tsx`), `no-async-in-client-component` (reports an async default export in any `page.tsx` or `layout.tsx`; leave it off if you use async pages), `no-use-client-in-server` (`"use client"` in `loading.tsx`, `error.tsx`, `not-found.tsx`, `head.tsx` or `template.tsx`).
- Security: `no-eval`, `no-implied-eval`, `no-new-func`, `no-dangerously-set-inner-html`, `no-unsafe-fetch` (dynamic URLs), `no-secrets-in-client` (hard-coded secrets in client files), `require-safety-comment` (every escape hatch — `unsafeHtml`, `unsafeSql`, `unsafeUrl`, `unsafePath`, `unsafeUnwrap`, `acrossTenants`, raw SQL, `dangerouslySetInnerHTML`, `innerHTML`, relaxed CSP, granted capabilities, `csrf = false` — needs a `// SAFETY: <reason>` comment; same findings as `pledge audit`). `no-unvalidated-input`: in handlers whose request is a `PledgeRequest` or `UntrustedRequest` (or a `defineApiRoute` handler), reading `req.params`, `req.query`, `req.url.searchParams`, `req.body`, `req.headers` or `req.cookies` — or a property inside a `req.input.*` box — without `validate()`; the same reads are type errors on `UntrustedRequest`. It also follows raw input in handlers of a web `Request`, in pages and from the request helpers.
- Named exports: `pledgePlugin` (same object as the default export), `findUnjustifiedEscapeHatches`, `ESCAPE_HATCH_PATTERNS`, `hasClientDirective`.

## Notes

File-name based rules normalize Windows path separators.

## License

MIT
