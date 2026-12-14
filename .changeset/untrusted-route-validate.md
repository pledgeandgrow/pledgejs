---
"pledgestack-api": minor
"pledgestack-shared": minor
---

`defineApiRoute(handler, { validate: { params, query, body, headers, cookies } })` now validates the declared request inputs (zod-like `safeParse`/`parse` schemas or type-guard predicates) before the handler runs and passes the typed values as the handler's second argument; a mismatch answers 400 `{ error: 'Invalid request', invalid: [...] }` without echoing schema issues or values. New `validateRequestInput()`. The raw `PledgeRequest` `params`/`query`/`headers`/`cookies`/`body` fields are marked `@deprecated` in favour of `req.input` (they keep working). ROADMAP goal 40.
