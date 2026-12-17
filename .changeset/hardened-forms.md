---
"pledgestack": minor
"create-pledge-app": minor
---

Hardened forms (`pledgestack/kit`): `action({ protect: 'default' | 'public' | 'strict' | {...} })` with `myAction.issueGuard()` and `<Form guard>`, or a guard inside a plain HTML form. A guarded form is checked, cheapest first, for per-form rate limits and lockouts per IP and account, a signed single-use form token bound to the browser, user, action and fields, refusal of fields outside the form, a honeypot, a minimum fill time, and proof of work (SHA-256, solved in the browser, no third party) whose difficulty rises after failures. Every refusal returns one generic error and is audited with its reason (`meta.guard`). `redisGuardStore` shares used tokens and counters across instances. `createUploader` now refuses active content (PDF JavaScript, launch actions, embedded files; images carrying HTML, script or PHP) and takes an optional `scan` hook with a `quarantine` store.

`pledgestack/server` adds `clientIp()`. `pledge add auth` now generates a hardened sign-in (`protect: 'strict'`) whose only JavaScript is the guard, a vanilla sprout from `pledgestack/kit/guard-fields` (about 7.5 kB, no React). The portal starter's invite form is guarded.
