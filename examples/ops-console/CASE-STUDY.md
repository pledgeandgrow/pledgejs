# Case study: an internal operations console on PledgeJS

`examples/ops-console` is the kind of tool a support or finance team uses every day. It handles personal data, moves money (refunds) and must leave a trail. I built it to test PledgeJS's security claims on real features rather than demos. This report covers:

- what the app does;
- what the framework secured without app code, and what I had to write;
- the measured numbers;
- the problems I hit, listed in full in [FRICTION.md](FRICTION.md).

All numbers come from one Windows 11 machine (AMD Ryzen 7 250, 16 threads, 34 GB) on Node 24.10 against the production build served by `pledge start`, measured on 2026-12-14. They are single-machine measurements, not benchmarks.

## What the app does

| Area | Behaviour |
| --- | --- |
| Sign-in | Email and password (scrypt), account lockout after 5 failures, the same answer for unknown accounts, a new session id at sign-in. Sessions are encrypted, revocable and stored server-side (SQLite). The cookie is `HttpOnly` and `SameSite=Strict`. |
| Roles | admin, support and viewer, defined with `definePermissions`. Navigation hides what a role cannot do. Every page and endpoint checks again on the server. |
| Step-up | Revealing PII, exporting or erasing a customer, approving or rejecting a refund, and changing a flag all need a TOTP code from the last 5 minutes. |
| Customers | List and detail views, always masked (fixed-width masks). Phone and address are encrypted at rest with a rotatable key ring. A support agent can reveal one customer for 5 minutes per session; this needs step-up and is audited. |
| GDPR | Access export (JSON). Erasure requires typing "erase customer" plus step-up; it anonymises the profile and keeps orders and refunds for 7 years with a recorded reason. Retention anonymises customers not seen for 3 years and drops expired key-value rows. |
| Refunds | Request (support or admin; the support path sits behind a flag), then approve or reject (admin plus step-up). **Two-person rule:** the requester can never decide. This is enforced in the app and again by a database `CHECK`, which catches a racing second approver or a bypassed app check. Over-refunds are refused, counting pending requests. |
| Feature flags | Three flags stored in SQLite, evaluated on the server, changeable by admins with step-up, audited. |
| Audit log | Every sign-in (including failures and CSRF refusals), step-up, reveal, export, erase, refund and flag change, with before and after values. Hash-chained; the chain is verified on every view of `/audit` and by the health page. Pruning keeps a verifiable anchor. |
| Operations | `/system` health page (database, migrations, audit chain, retention, sessions, memory). `/api/readyz` readiness, `/health` liveness, graceful shutdown (timers stopped, traces flushed, database closed), OTLP tracing, encrypted backups with a restore drill, Dockerfile and compose. |

The code is about 2,250 lines of TypeScript under `app/` (17 lib modules, 11 pages, 12 route handlers), two SQL migrations, and 800 lines of tests. Every page renders on the server with **zero client JavaScript**. All forms are plain HTML posts with a 303 redirect afterwards (Post/Redirect/Get), so the app works with JavaScript off.

## What PledgeJS secured vs what I wrote

**From the framework, without app code** (each item verified by a test or e2e step listed in brackets):

- **Response headers:** a strict CSP with per-request nonces, Trusted Types (`require-trusted-types-for 'script'`) and `frame-ancestors 'none'` on every page [e2e login test].
- **Build and start-up:** strict-mode policy refuses every `unsafe.*` opt-out. It also enforces:
  - capabilities (`db`, `env`, `fs:write:./data`);
  - a secret scan of the sources (it caught a test fixture, F-19);
  - an SBOM;
  - a build integrity record that `pledge start` verifies before serving [observed when a partial build was refused].
- **Runtime sandbox:** `pledge start` runs under Node's permission model (writes only to `./data`) with an egress allowlist and an SSRF guard [the e2e suite and restore drill run under it, after fix F-01].
- **Kit `action()`:**
  - CSRF double-submit check, schema validation, permission check, step-up check (`authAt`/`amr`, 5 min) and the confirm phrase [unit and e2e tests];
  - one hash-chained audit entry per call with before and after values;
  - `.pii()` values redacted in the audit log [the unit test asserts the password never appears].
- **Auth (`pledgestack/auth`):** scrypt, lockout, encrypted revocable sessions with id regeneration, TOTP with replay refusal after fix F-05 [unit tests].
- **Kit data and privacy:** field encryption for `.encrypted()` columns, the GDPR data collectors (export and anonymise), the retention runner, and migrations with checksums.
- **Platform:** rate limiting on mutations, `/health`, draining `/ready` and shutdown hooks.

**What I wrote** (and every comparable app would have to):

- the role-to-permission mapping, page guards and the "hide what you cannot do" UI;
- the two-person rule (app check plus a database `CHECK` plus a conditional `UPDATE`);
- display masking and step-up-gated, per-customer reveal grants (F-17);
- SQLite adapters for the session/lockout/MFA key-value store, flags and the audit sink with chain verification and pruning (F-11, about 170 lines);
- an app readiness probe (F-10), the login and step-up forms (F-16), and error-code mapping for redirects;
- backup and restore scripts and the drill (F-26), and the Dockerfile and compose adapted for a monorepo (F-03).

In short, the framework made the *mechanisms* cheap to use correctly: CSRF, sessions, step-up, audit, encryption and headers each took one line or one option. The app-specific *rules* still had to be written: who may see what, the two-person rule, masking. So did the glue for SQLite as the store behind every security feature.

## Measured numbers

| Measure | Result |
| --- | --- |
| Client JS per page (11 pages, brotli) | **0.0 kB** on every route; budget 100 kB; "all routes within their JS budget" |
| `pledge build`, strict, cold (no caches) | 3.7 s wall time (46 modules) |
| `pledge build`, warm | 2.7 s wall time (pledgepack 0.13 s incremental; the rest is route types, SBOM, integrity record) |
| Server bundle | 360 KB (`.pledge/server`) |
| HTML per page | 4.1 to 9.6 KiB |
| Sign-in POST (scrypt) | 124 to 194 ms |

Request latency: 200 sequential requests per route on one keep-alive client after 20 warm-up requests, signed in as an admin, seeded database (40 customers, 79 orders):

| Route | p50 | p95 | p99 |
| --- | --- | --- | --- |
| `/health` | 0.65 ms | 1.3 ms | 1.8 ms |
| `/api/readyz` (quick_check) | 3.1 ms | 4.6 ms | 5.5 ms |
| `/` overview | 5.7 ms | 7.4 ms | 9.6 ms |
| `/customers` (decrypt plus mask 20 rows) | 8.0 ms | 10.1 ms | 11.8 ms |
| `/customers/cus_001` | 7.1 ms | 10.7 ms | 14.2 ms |
| `/orders` | 13.2 ms | 29.4 ms | 42.5 ms |
| `/refunds` | 6.6 ms | 8.0 ms | 14.2 ms |
| `/audit` (verifies the whole chain) | 6.3 ms | 8.7 ms | 14.0 ms |

`/audit` and `/system` verify the full audit chain on every view, so their cost grows linearly with the log. At much larger logs this should move to an incremental check.

Tests:

| Suite | Count | Time |
| --- | --- | --- |
| App unit tests (`examples/ops-console/test`, vitest, 2 workers) | 30 in 6 files | about 5 s |
| Playwright e2e (installed Chrome, `pledge start` with the sandbox) | 7 tests: login, CSRF, role denial, PII masking and reveal, two-person rule, audit, ops probes | about 27 s |
| Restore drill (real server, encrypted backup, tamper refusal, restore, re-serve) | 12 checks | about 15 s |
| Framework tests added with the fixes | 7 (TOTP replay 4, sandbox dependency paths 1, page `HttpError` status 2) | |

Commands that pass: `pledge audit` ("No escape hatches found"), `pledge docker check`, `pledge doctor` (no errors), and `pledge qualify` from the repository root (11 rules passed; `tenant-leak` was then recorded as open coverage, F-22, and is covered now). CI runs everything through `node scripts/ops-console-e2e.mjs` (job `ops-console` in `.github/workflows/ci.yml`).

Not measured or not verified: concurrency and throughput under load, Linux or containers, the Docker image (never built, because that would download base images), and an OTLP collector beyond a local receiver.

## Friction summary

I recorded 28 items in [FRICTION.md](FRICTION.md): 4 high, 12 medium (one security-relevant), 11 low, and 1 group of docs gaps. Four were fixed with the case study, with tests: F-01, F-02, F-05 and F-06. Many of the others were fixed later: the table in FRICTION.md has the present status. The ones that shaped the work most, as they were then:

1. **F-01 (fixed):** `pledge start` crashed for any app inside the pnpm workspace because the permission sandbox could not read dependencies. The repo's own e2e scripts had been switching the sandbox off.
2. **F-02 (fixed):** the documented `permissions.assert()` and `HttpError` pattern produced a 500 on pages, including the portal starter's 404.
3. **F-04 (workaround, fixed since):** the workspace resolves two React versions, so kit components with hooks (`<ConfirmAction>`) crash during SSR.
4. **F-03 (workaround):** `pledge docker` cannot build a monorepo app and has no story for stateful apps.
5. **F-05 (fixed, security):** the TOTP replay guard accepted an older code after a newer one.
6. **F-08 (open, fixed in 0.4):** tracing from app code exports DB spans but no request spans, contrary to the ops checklist.
7. **F-11 (workaround, fixed in 0.4):** SQL apps had to hand-write their session, flag and audit stores. Now `sqlKeyValueStore`, `sqlFlagStore` and `sqlAuditLog` from `pledgestack/kit` do it.

## Deployment

Deployment was **out of scope**: no accounts, no hosting, nothing was deployed. The instructions are in [README.md](README.md#deploying). They cover generating real secrets, the container files, the data volume, backups and tracing. The container files pass `pledge docker check` but were never built.
