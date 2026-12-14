---
"pledgestack-shared": minor
"pledgestack-server": minor
"pledgestack-api": minor
"pledgestack-eslint-plugin": minor
---

`Untrusted<T>` at the type level (ROADMAP-2 goal 139). New `UntrustedRequest` type: a request without the raw `params`, `query`, `headers`, `cookies` and `body` fields, so handlers typed with it can only read inputs through `validate(schema, req.input.x)`. `defineApiRoute(handler, { validate })` now types its handler's request as `UntrustedRequest` (read the validated values from the second argument). New lint rule `pledge/no-unvalidated-input` reports the same reads — plus `req.url.searchParams` and property reads inside `req.input.*` — in handlers typed with `PledgeRequest`.
