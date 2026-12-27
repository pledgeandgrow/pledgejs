# Security overview

PledgeJS is a framework for apps that handle money, people and private
data, so its security claims have to hold up. This page is the short
version: what is protected by default, what you turn on, the threat model,
the exploit classes with the test behind each one, what is still missing,
and how to report a vulnerability.

The rule we hold ourselves to, from the [vision](../VISION.md#honesty-rule):

<!-- include: ../VISION.md#honesty-rule -->
No framework eliminates every attack vector. PledgeJS eliminates exploit
classes one at a time, by construction, and proves each with a test that
must fail if the protection regresses. Every claim below links that test.

## On by default

<!-- include: ../README.md#secure-by-default -->
The table of default protections, each with the test that fails if it
regresses, is in the [README](../README.md#secure-by-default).

Turning one of these off takes an explicit setting in `pledge.config.ts`: an
`unsafe` key, or a switch such as `csrf: false`, `securityHeaders: false` or
`rateLimit: false`. It is logged at startup and listed by `pledge audit`.
Under `security: 'strict'`, switching off a protection is a configuration
error instead.

## What you turn on

These protections exist and are tested, but your app has to ask for them.

| Protection | How | Proof |
|---|---|---|
| High-security profile: config errors instead of warnings, raw request input refused, strict supply-chain scan, rate limits on every mutation, COEP | `security: 'strict'` in `pledge.config.ts` (the admin starter uses it) | [`config.test.ts`](../packages/shared/src/config.test.ts), [`isolation-headers.test.ts`](../packages/server/src/isolation-headers.test.ts) |
| Sessions that can be revoked before they expire | `session: { store: 'redis' }` (or any store) | [`session-factory.test.ts`](../packages/auth/src/session-factory.test.ts) |
| Encrypted session payload (AES-256-GCM) | `session: { encrypt: true }` | [`session-factory.test.ts`](../packages/auth/src/session-factory.test.ts) |
| Rate limits shared across instances | `rateLimit: { store: redisRateLimitStore({ client }) }` | [`rate-limit-store.test.ts`](../packages/server/src/rate-limit-store.test.ts) |
| Field encryption at rest | `.encrypted()` on a schema field | [`field-encryption.test.ts`](../packages/kit/src/field-encryption.test.ts) |
| Recent re-authentication for sensitive actions | `stepUp` on an `action()` | [`step-up.test.ts`](../packages/auth/src/step-up.test.ts) |
| One-time submission tokens (no replayed posts) | `replay` on an `action()` | [`replay.test.ts`](../packages/kit/src/replay.test.ts) |
| A typed confirmation phrase, refused from framed pages (clickjacking) | `confirm` on an `action()` | [`confirm-action.test.ts`](../packages/kit/src/confirm-action.test.ts) |
| Refuse to serve a build that differs from its integrity record | `pledge start --verify` | [`start-verify.test.ts`](../packages/cli/src/commands/start-verify.test.ts) |
| Linux Landlock sandbox (partial, see below) | `pledge start --sandbox` | [`os-sandbox.test.ts`](../packages/server/src/os-sandbox.test.ts), [`start-sandbox.test.ts`](../packages/cli/src/commands/start-sandbox.test.ts) |

## Threat model

<!-- include: security.md#3-threat-model -->
What the framework defends against, and what stays the application's job,
is in [security.md, section 3](security.md#3-threat-model).

## Exploit classes

<!-- include: security.md#8-exploit-class-table -->
The exploit-class table (exploit class, mechanism, the test that must fail,
status) is in [security.md, section 8](security.md#8-exploit-class-table).

## Known gaps

What is not done yet, without softening:

- **No external security review.** The scope is written
  ([security-review-scope.md](security-review-scope.md)); no reviewer has
  been engaged and no findings are published (ROADMAP goal 100). Until
  then, treat every claim here as tested by us, not audited by anyone else.
- **Tenant isolation is `covered`, within limits.** Queries, caches, jobs, files and links are
  kept apart, and a test asks every page and route of four starters for another
  customer's rows
  ([`starter-tenants.test.ts`](../packages/create-pledge-app/src/starter-tenants.test.ts)).
  The query guard checks that a query names a tenant, not that it is the right
  one, and does not look into views, functions or `db.exec()`. Postgres
  row-level security closes those gaps, but only for tables that ask for it
  (`rowSecurity: true`); SQLite has nothing like it
  ([details](security.md#one-customers-data-for-another)).
- **Unvalidated input is `covered`, within limits.** Raw reads through the
  framework throw under `security: 'strict'`. A web handler's own `Request`
  cannot be blocked, so there the lint rule is the check; it does not follow
  `request.headers.get()` or values passed to another file
  ([details](security.md#checked-request-input)).
- **CSRF is `covered` for writes.** A `GET` handler that changes something is
  not checked: use another method. `middleware.ts` runs before the check, so
  it must not change anything either.
- **DNS rebinding is `covered` once the app names itself.** Without `siteUrl`
  or `allowedHosts`, `pledge start` cannot tell its own names from others: it
  answers to all of them and warns. On Vercel the deployment's own names are
  known. The edge adapters leave this to the platform, which routes by host
  name.
- **Brute force is `covered`, within limits.** Failures are counted exactly
  across servers that share a store with `increment`. The guard per address
  shares `session.store` only when it is a store object: with `store: 'redis'`
  call `setBruteForceStore()` yourself, or each server counts alone. Each server lets a
  client try as many guesses at once as it has left, so a burst spread over
  three servers can try up to three times the limit before it is locked out.
  A sign-in in a server action needs its own lockout; `pledge doctor` names
  those that have none.
- **The Linux sandbox profile is partial** (ROADMAP goal 48). The Landlock
  profile and the `landrun`/bubblewrap commands are tested, but no CI job
  runs a server under them yet. The seccomp syscall list is compiled to a
  BPF filter and loaded through bubblewrap
  ([`seccomp.test.ts`](../packages/server/src/seccomp.test.ts) checks what
  the program does to every syscall number), but it has not run on a real
  kernel in CI, and landrun cannot load it.
- **Node's permission model does not cover `node:sqlite`.** While writing
  the [tutorial](tutorial/admin-dashboard.md) we saw, on Node 24.10, a
  SQLite database file written without a write grant. This was a manual
  check; no test covers it yet.
- **SAML** still verifies with a built-in subset of exclusive C14N by
  default. A verifier that delegates to `@node-saml/xml-crypto` exists and
  is fail-closed, but is not the default yet (ROADMAP goal 54).
- **Rate limits** use the per-process store in the starters, which opt in
  with `rateLimit.allowPerProcessStore: true` for a single instance. An app
  without a shared store or that opt-in does not start in production
  (ROADMAP goal 77).
- **npm provenance** is configured, but pledgestack 0.3.0 and
  create-pledge-app 0.2.0 were published without an attestation: pnpm 11
  ignored the setting. The release workflow was corrected since; check your
  installed version with `npm audit signatures`.

The full list of unfinished goals, generated from the roadmap, is in
[STATUS.md](status/STATUS.md#known-limitations). The build engine has its
own register: pledgepack's
[SECURITY-100](https://github.com/pledgeandgrow/pledgepack/blob/main/docs/SECURITY-100.md).

## Reporting a vulnerability

<!-- include: ../SECURITY.md#reporting-a-vulnerability -->
How to report a vulnerability privately is in
[SECURITY.md](../SECURITY.md#reporting-a-vulnerability).

<!-- include: ../SECURITY.md#supported-versions -->
Supported versions are listed in
[SECURITY.md](../SECURITY.md#supported-versions).

## Read more

- [Security model, threat model and cryptographic policy](security.md)
- [Security register (SECURITY-100)](SECURITY-100.md): 100 hardening goals,
  each `[x]` naming its regression test
- [Security regression corpus](../SECURITY.md#security-regression-corpus):
  every fixed security bug and the test that keeps it fixed
- [Ops hardening checklist](ops-hardening.md) for self-hosting
- [Tutorial](tutorial/admin-dashboard.md): what is secured at each step of
  building an admin app
