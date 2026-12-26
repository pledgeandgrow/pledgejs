# Security Policy

## Reporting a vulnerability

**Do not open a public GitHub issue for a security vulnerability.**

Report vulnerabilities privately to the maintainers at:

- **security@pledgeandgrow.dev**

Include: affected version(s), a description of the issue, reproduction steps
or a proof of concept, and your assessment of impact. We aim to acknowledge
reports within 72 hours and to ship a fix or publish a mitigation within 30
days for confirmed vulnerabilities, coordinated with the reporter.

## Safe harbour

We want people to look for security problems in PledgeJS, and we will not
take legal action against anyone who does so in good faith. Research that
follows this policy is authorised by us. If someone else brings a claim
against you for it, we will say that you acted within this policy.

Good faith means:

- you test only your own installation, or systems you have permission to test;
- you do not read, change or delete data that is not yours, and you stop
  and tell us if you come across any;
- you do not degrade a service other people use (no denial of service, no
  spam);
- you give us a reasonable time to fix the problem before you publish it.
  We aim for 90 days at most, and we will agree a date with you.

We will acknowledge your report within 72 hours, keep you informed while we
work on it, credit you in the advisory unless you ask us not to, and publish
the advisory with the fix. We do not pay bounties at the moment.

This policy covers the code in this repository and the packages published
from it. It does not cover apps other people build with it, or their
servers: for those, follow their own policy.

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.6.x   | Yes       |
| < 0.6   | No        |

The framework is pre-1.0: security fixes land on the latest 0.x line only.

## Security posture

PledgeJS is built as a secure-by-default framework. Highlights:

- Security headers, CSP, same-origin CSRF checks, brute-force protection,
  request-body limits and the SSRF guard on server `fetch` are **on by
  default**, not opt-in.
- `security: 'strict'` in `pledge.config.ts` turns explicit weakening of any
  protection into a hard config error and closes the Vite-build escape
  hatch — see `docs/security.md`.
- `pledgestack/auth` provides scrypt password hashing, TOTP,
  WebAuthn, OAuth/PKCE, JWT (ES256/JWKS), SAML, RBAC/ABAC, API keys, session
  management with optional server-side revocation and key rotation, CSRF,
  SSRF/XSS/path-traversal/prototype-pollution guards, rate limiting, and
  audit logging.
- The framework runtime is plain TypeScript: PledgeJS ships no native
  code that runs inside Node.
- The production bundler (`pledgepack`) is a native Rust and Zig binary,
  run by the CLI as a separate process, distributed with
  SHA-256 sidecars verified fail-closed at install time, Sigstore/cosign
  keyless signatures, and npm `--provenance` publishing.
- `pledge build` runs a supply-chain scan (secret-pattern + license audit);
  `supplyChain: 'strict'` fails the build on findings.

## Exploit classes

Each exploit class below has a row (same ID) in the exploit-class table in
[`docs/security.md`](docs/security.md#8-exploit-class-table) naming the
mechanism, the tests that must fail if it regresses, and its status. CI
(`scripts/check-exploit-table.mjs`) fails if this list and the table
disagree.

- `xss` — cross-site scripting
- `sql-injection` — SQL injection
- `open-redirect` — open redirect
- `path-traversal` — path traversal
- `csrf` — cross-site request forgery
- `secret-leak` — secret leak to the client
- `unvalidated-input` — unvalidated request input
- `supply-chain` — supply-chain module abuse
- `ssrf` — server-side request forgery
- `dns-rebinding` — DNS rebinding
- `brute-force` — brute force
- `tenant-leak` — tenant data leak

## Security regression corpus

Every fixed security bug gets a named regression test, listed here as
`SR-NNN`, its exploit class, what was wrong, and the test (file and test
name) that fails if it comes back. `node scripts/check-security-tests.mjs`
checks that every listed file exists and contains the named test, that ids
are unique and in order, and that every `*-fix(es)` / `*-hardening` security
test file is listed at least once. Add an entry with the fix.

- **SR-001** `tenant-leak` — Text fields containing NUL were silently truncated by SQLite, so a stored value differed from the validated one (found by the tenancy property test). Test: `packages/kit/src/schema.test.ts` › "text fields refuse NUL instead of storing a truncated value"
- **SR-002** `tenant-leak` — A tenant id supplied in form input could override the session's tenant on insert. Test: `packages/kit/src/tenancy.test.ts` › "the tenant id cannot be smuggled in through input"
- **SR-003** `unvalidated-input` — NoSQL operator injection: `{ $ne: null }` in a login body matched any user. Test: `packages/api/src/nosql-injection-fix.test.ts` › "strips $ne (the classic auth-bypass) by default"
- **SR-004** `unvalidated-input` — Prototype pollution through `__proto__`/`constructor` keys in query objects. Test: `packages/api/src/rc-hardening.test.ts` › "strips __proto__/constructor/prototype and does not alter the result prototype"
- **SR-005** `brute-force` — Rate-limit buckets grew without bound under a distinct-key flood (memory DoS). Test: `packages/api/src/rc-hardening.test.ts` › "evicts old keys instead of growing without limit under a distinct-key flood"
- **SR-006** `brute-force` — API rate limits keyed on the spoofable X-Forwarded-For header. Test: `packages/api/src/tier3-fixes.test.ts` › "keys rate limits on req.ip, not spoofable X-Forwarded-For"
- **SR-007** `open-redirect` — Backslash and control-character redirect targets that browsers treat as protocol-relative were allowed. Test: `packages/auth/src/robustness-fixes.test.ts` › "rejects backslash / control-char redirects that browsers treat as protocol-relative"
- **SR-008** `xss` — The HTML sanitizer could be bypassed by nesting a dangerous token inside itself. Test: `packages/auth/src/robustness-fixes.test.ts` › "cannot be bypassed by nesting a dangerous token inside itself"
- **SR-009** `unvalidated-input` — A `/api/*` permission pattern also matched sibling paths sharing the prefix (`/api-admin`). Test: `packages/auth/src/robustness-fixes.test.ts` › "does not let "/api/*" match sibling paths sharing the prefix"
- **SR-010** `ssrf` — The unspecified address 0.0.0.0 (which routes to localhost on Linux) passed the SSRF check. Test: `packages/auth/src/ssrf-fixes.test.ts` › "blocks the unspecified address (routes to localhost on Linux)"
- **SR-011** `ssrf` — IPv4-mapped IPv6 literals (`::ffff:127.0.0.1`) bypassed the private-range check. Test: `packages/auth/src/ssrf-fixes.test.ts` › "blocks IPv4-mapped IPv6 loopback/private literals"
- **SR-012** `secret-leak` — The Authorization header was forwarded to another origin on redirect. Test: `packages/auth/src/ssrf-fixes.test.ts` › "does not forward Authorization across origins on redirect"
- **SR-013** `ssrf` — An allowlisted internal host could redirect the server to a cloud metadata address. Test: `packages/server/src/ssrf-guard.test.ts` › "an allowed internal host is reachable, but its redirect to a metadata address is refused"
- **SR-014** `csrf` — A forged cross-origin request without Sec-Fetch-Site passed when allowedOrigins was configured. Test: `packages/auth/src/csrf.test.ts` › "rejects a forged cross-origin request that omits Sec-Fetch-Site, when allowedOrigins is configured"
- **SR-015** `csrf` — A disallowed-origin CORS preflight was answered with a 204 success. Test: `packages/server/src/security-fixes.test.ts` › "rejects a disallowed-origin preflight (not a 204 success)"
- **SR-016** `secret-leak` — CORS reflected `*` together with credentials. Test: `packages/server/src/security-fixes.test.ts` › "answers * without credentials when credentials + wildcard are combined"
- **SR-017** `unvalidated-input` — SAML: an assertion issued for another service provider was accepted (cross-SP replay). Test: `packages/auth/src/saml-fixes.test.ts` › "rejects an assertion issued for a different audience (cross-SP replay)"
- **SR-018** `unvalidated-input` — SAML: RSA-SHA1 / SHA-1 digests were accepted by default. Test: `packages/auth/src/saml-fixes.test.ts` › "rejects RSA-SHA1 / SHA-1 digests by default"
- **SR-019** `unvalidated-input` — SAML signature wrapping: a forged sibling assertion could grant an identity. Test: `packages/auth/src/saml.test.ts` › "resists signature wrapping — a forged sibling assertion does not grant identity"
- **SR-020** `secret-leak` — Password hashes used a fixed salt (equal passwords gave equal hashes). Test: `packages/auth/src/crypto-fixes.test.ts` › "uses a random salt (two hashes of the same password differ)"
- **SR-021** `unvalidated-input` — Consent cookies were not signed, so a forged cookie was trusted. Test: `packages/privacy/src/privacy-fixes.test.ts` › "rejects a forged cookie (no valid signature)"
- **SR-022** `path-traversal` — A JWT `kid` containing `../` could resolve a key file outside the key directory. Test: `packages/auth/src/jwt.test.ts` › "kid path-traversal values never resolve a key"
- **SR-023** `xss` — Cookie `Path` values could inject extra cookie attributes. Test: `packages/server/src/server-utils.test.ts` › "rejects a Path that would inject cookie attributes"
- **SR-024** `unvalidated-input` — Internal `x-pledge-*` / `x-middleware-*` request headers could be spoofed by clients in mixed casing. Test: `packages/server/src/parsers.fuzz.test.ts` › "stripInternalRequestHeaders leaves no spoofable x-pledge-*/x-middleware-* header in any casing"
- **SR-025** `unvalidated-input` — A forged X-Forwarded-For from an untrusted peer changed the client identity. Test: `packages/server/src/security-e2e.test.ts` › "untrusted peer: forged x-forwarded-for does not reassign identity"
- **SR-026** `path-traversal` — CDN purge built API paths from unchecked zone/service ids (path injection). Test: `packages/server/src/cdn-purge.test.ts` › "rejects path-injecting zoneId/serviceId values"
- **SR-027** `xss` — Spreadsheet formula injection in CSV exports. Test: `packages/kit/src/data-table.test.tsx` › "exports CSV with formula-injection protection and safe headers"
- **SR-028** `unvalidated-input` — Email header injection through CR/LF in addresses or subjects. Test: `packages/kit/src/email.test.ts` › "refuses header injection and bad addresses"
- **SR-029** `ssrf` — The safe fetch re-resolved DNS after the check and pinned an unchecked address (DNS rebinding), falling back to the system resolver on failure. Test: `packages/auth/src/ssrf-hardening.test.ts` › "resolves once and connects to exactly the validated address"
- **SR-030** `ssrf` — IPv4 addresses embedded in NAT64, 6to4 and IPv4-compatible IPv6 literals skipped the private-range checks. Test: `packages/auth/src/ssrf-hardening.test.ts` › "blocks IPv4 embedded in NAT64, 6to4 and IPv4-compatible IPv6"
- **SR-031** `xss` — Uploads were validated against the client's claimed type, and SVG was accepted by default. Test: `packages/api/src/upload-ext.test.ts` › "cannot smuggle SVG through an allowed type"
- **SR-032** `brute-force` — Without a resolved IP, API rate limits fell back to client-controlled X-Forwarded-For / X-Real-IP. Test: `packages/api/src/tier3-fixes.test.ts` › "never falls back to client forwarding headers when req.ip is missing (PJK-5)"
- **SR-033** `open-redirect` — The legacy `verifyOAuthState` returned any signed redirect target, including other origins. Test: `packages/auth/src/token-purpose.test.ts` › "refuses redirects that leave the origin, like OAuthManager"
- **SR-034** `csrf` — The legacy OAuth state had no browser binding, so a state started by an attacker could be completed by a victim. Test: `packages/auth/src/token-purpose.test.ts` › "binds the state to the initiating browser when a binding is given"
- **SR-035** `secret-leak` — The dev email inbox was served whenever NODE_ENV was not exactly "production". Test: `packages/kit/src/email.test.ts` › "serves the dev inbox only in development/test or when enabled explicitly (PJK-6)"
- **SR-036** `unvalidated-input` — RBAC route rules were exact-string lookups, so `/admin/`, `//admin` or `/x/../admin` skipped them. Test: `packages/auth/src/rbac-abac.coverage.test.ts` › "canAccessRoute normalises paths and matches [param] and * patterns, most specific first (PJK-18)"
- **SR-037** `unvalidated-input` — Field decryption accepted truncated AES-GCM tags, making forgeries far cheaper. Test: `packages/kit/src/field-encryption.test.ts` › "rejects truncated GCM tags and odd IV lengths (PJK-4)"
- **SR-038** `brute-force` — Form actions and webhooks fully buffered chunked bodies with no Content-Length (memory DoS). Test: `packages/kit/src/action-body-limit.test.ts` › "answers 413 for an oversized chunked urlencoded body"
- **SR-039** `unvalidated-input` — An async page under loading.tsx that refused the request (HttpError, redirect(), notFound()) still answered 200 with the loading fallback, and the render fallbacks ran it again. Test: `packages/server/src/runtime-hardening.test.ts` › "an async page under loading.tsx that throws an HttpError answers 403, rendered once"
- **SR-040** `secret-leak` — CORS `origins: ['*']` with `credentials: true` reflected every origin with Allow-Credentials, so any site could read authenticated responses. Test: `packages/server/src/runtime-hardening.test.ts` › "answers * without Allow-Credentials when origins is [*] and credentials is on"
- **SR-041** `csrf` — WebSocket `allowedOrigins: ['*']` accepted cross-site upgrades that carried the visitor's cookies (cross-site WebSocket hijacking). Test: `packages/server/src/ws-upgrade.test.ts` › "'*' admits a cross-origin upgrade only when it carries no cookie (PJR-11)"
- **SR-042** `xss` — A nonce-less HTML response with no inline scripts fell back to script-src 'unsafe-inline'. Test: `packages/server/src/runtime-hardening.test.ts` › "a page with no inline scripts gets script-src without unsafe-inline"
- **SR-043** `unvalidated-input` — Duplicate cookies were last-wins, so a cookie planted by a sibling subdomain could shadow the real one. Test: `packages/server/src/runtime-hardening.test.ts` › "first occurrence wins and the record has no prototype"
- **SR-044** `brute-force` — The per-action rate-limit bucket was keyed by the unvalidated action id, so random ids minted a fresh bucket per request. Test: `packages/server/src/runtime-hardening.test.ts` › "unknown action ids never get their own rate-limit bucket (PJR-18)"
- **SR-045** `brute-force` — Failed sign-ins were read and then written back, so 50 wrong passwords sent at once counted as one and the lockout per address was avoided (0.4.0 and older). Test: `packages/server/src/auth-bruteforce-wiring.test.ts` › "50 guesses sent at once: five are tried, the address is locked"
- **SR-046** `csrf` — A write from a page of another site was let through when the browser sent no cookies, so it could sign a visitor in to the attacker's account (0.4.1 and older). Test: `packages/server/src/cross-site.test.ts` › "refuses one from another site and does not run"
- **SR-047** `unvalidated-input` — `validate()` and `defineApiRoute({ validate })` accepted any input when the schema came from `pledgestack/kit`: its refusal was handed to the app as if it were the checked value (0.5.0 and older). Test: `packages/kit/src/validate-kit-schemas.test.ts` › "defineApiRoute answers 400 to a body its kit schema refuses"
- **SR-048** `tenant-leak` — `serverCachedFetch({ cache: 'force-cache' })` with a `Headers` object ignored the headers, so two users with different credentials could get the same cached answer (0.6.0 and older). Test: `packages/server/src/tenant-cache.test.ts` › "keeps the entries of two users apart when their headers are a Headers object"
- **SR-049** `tenant-leak` — Cached fetches and `unstable_cache()` answered one tenant with the entry of another when nothing in the key told them apart (0.6.0 and older). Test: `packages/server/src/tenant-cache.test.ts` › "does not share the answer of two tenants that ask at the same moment"
- **SR-050** `tenant-leak` — The jobs of two tenants shared their keys, so one could swallow the other's, and a tenant's admin who could open the jobs dashboard saw and retried everyone's (0.6.0 and older). Test: `packages/kit/src/tenant-separation.test.ts` › "jobs %s: run as their tenant, are listed and retried by it only, and may use the same key"
- **SR-051** `tenant-leak` — In the `portal` starter a download link worked for people of other customers, and the files of tenants such as `a-b` and `ab` shared a folder (create-pledge-app 0.4.0 and older). Test: `packages/create-pledge-app/src/starter-tenants.test.ts` › "portal"
- **SR-052** `unvalidated-input` — `geoRestriction` blocked nobody under `pledge start` or in the edge handler, without a warning (0.6.0 and older). Test: `packages/server/src/country-gate.test.ts` › "pledge start refuses the listed countries on every address but the probes"
- **SR-053** `unvalidated-input` — `middlewarePath` was never read, so checks in a middleware under another name did not run (0.6.0 and older). Test: `packages/server/src/middleware-production.test.ts` › "loads that file and no other, in production and in dev"

## Threat model and cryptographic policy

What the framework itself contacts over the network, and when, is listed in
[`docs/network.md`](docs/network.md) and checked by a test. How to rebuild a
release and compare it with what was published is in
[`docs/verify-a-build.md`](docs/verify-a-build.md).

See [`docs/security.md`](docs/security.md) for the framework threat model,
the list of primitives implemented in-house (and the policy governing them),
and the residual-risk register in [`docs/status/STATUS.md`](docs/status/STATUS.md#known-limitations) (generated from ROADMAP.md).

## Scope notes

- The `pledgepack` native binary is fetched from GitHub Releases by its
  postinstall. The installer verifies the `.sha256` sidecar (fail-closed;
  `PLEDGE_SKIP_CHECKSUM=1` is an explicit, documented opt-out) and verifies
  the cosign signature when `cosign` is installed — set
  `PLEDGE_REQUIRE_SIGNATURE=1` to make missing signature verification a
  hard failure. Releases also ship a CycloneDX SBOM (`sbom.cdx.json`).
- `/.well-known/` is intentionally public — `security.txt` and ACME
  challenges are served from `public/.well-known/`. All other dot-paths are
  blocked.
- SAML verification implements a practical subset of exclusive C14N and is
  fail-closed; for highest-assurance SSO we recommend a dedicated,
  externally audited XML-DSig library (see `docs/status/STATUS.md`, known limitations).
