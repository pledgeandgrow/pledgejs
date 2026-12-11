---
"pledgestack-shared": minor
"pledgestack-server": minor
"pledgestack-api": minor
"pledgestack-auth": minor
"pledgestack-core": minor
"pledgestack": minor
---

Typed sinks (ROADMAP goals 34–37, 40).

- `SafeHtml`: the `html` tagged template escapes every interpolation;
  `unsafeHtml(markup, justification)` is the audited escape hatch.
  `PledgeResponse.html()` and `pledgestack-api`'s `html()` now accept only
  `SafeHtml` (a raw string is a type error and throws at runtime).
- `SafeUrl`: `safeUrl(input, { base, allowedOrigins })` rejects
  `javascript:`/`data:`, protocol-relative `//host`, backslashes and control
  characters. `redirect()`, `PledgeResponse.redirect()`, `pledgestack-api`'s
  `redirect()` and route-guard `redirectTo` take a `SafeUrl` or a same-origin
  path literal (`'/login'`). `pledgestack-auth` adds `toSafeRedirectUrl()`.
- `sql` tagged template with `$n`/`?` placeholders, nested fragments,
  `sql.identifier()`, `sql.join()` and `unsafeSql()`. Every built-in
  `DatabaseAdapter` gains `query(sql\`...\`)`, which refuses strings.
- `SafePath`: `safePath(root, userPath)` (no `..`, absolute paths, drive
  letters, NUL or symlink escapes). Static serving, the image optimizer,
  SEO file reads and `handleUpload` resolve paths through it.
- `Untrusted<T>`: `req.input` (and `untrustedInput()` in server code) exposes
  params, search params, headers, cookies and body as opaque values read via
  `validate(schema, input)` (zod-like `safeParse`/`parse` or a predicate).

Migration: wrap HTML bodies in `html\`...\`` (or `unsafeHtml` with a
justification), pass redirect targets through `safeUrl()` unless they are
same-origin path literals, and replace raw-string queries with `sql\`...\``.
The raw `req.params`/`req.query`/`req.cookies` fields remain for now.
