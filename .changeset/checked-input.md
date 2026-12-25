---
"pledgestack": minor
"create-pledge-app": minor
---

- **Security: `validate()` works with `pledgestack/kit` schemas.** A schema made with `defineSchema`, `f.*` or `defineSearchParams` never refused anything in `validate()`, `safeValidate()` or `defineApiRoute({ validate })`: the refusal was handed to the app as if it were the checked value. **Breaking** if you worked around it: `validate()` now returns the value itself, not `{ ok, value }`, and throws on bad input.
- **Under `security: 'strict'`, raw request input is refused.** **Breaking** for strict apps: `req.params`, `req.query`, `req.cookies`, `params()`, `searchParams()`, `cookies()` and `headers()` throw and name the replacement, `validate(schema, req.input.x)`. Without strict they still work, and `pledge dev` names each route that reads them.
- **Pages get checked input.** `export const input = { params, searchParams }` in a page: the component receives the checked, typed values (`PageInputProps<typeof input>`), refused params are a 404 and refused search params a 400, before the page runs.
- **New: `cookie(name, schema)`** in `pledgestack/server` reads one cookie through a schema, and gives `undefined` when it is absent or refused.
- **The ESLint plugin has a `recommended` set.** `pledge/no-unvalidated-input` now also follows form posts, JSON bodies, search params, cookies and page props to a schema. **Breaking** for apps that already use the rule: it reports more.
- **New apps have `npm run lint`.** Every starter uses the recommended rules without exceptions, and so does the code `pledge add` writes.
