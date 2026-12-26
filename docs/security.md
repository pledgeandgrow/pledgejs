# Security Model, Threat Model & Cryptographic Policy

This document is the security reference for PledgeJS: what the framework
defends against by default, which primitives are implemented in-house and
why, and how to run a high-security (`security: 'strict'`) deployment.

---

## 1. Secure-by-default posture

The following are **on by default** for every app — no config required:

| Protection | Where | Default |
| --- | --- | --- |
| Security headers (nosniff, frame-deny, Referrer-Policy, Permissions-Policy, COOP/CORP, HSTS on HTTPS, …) | `packages/server/src/security-headers.ts` | `securityHeaders: true` |
| Content-Security-Policy | same — nonce-based `script-src 'self' 'nonce-…' 'strict-dynamic'` when the handler stamps a nonce; `'sha256-…'` hashes of the inline scripts for cached HTML (`'unsafe-inline'` only when neither is available); Trusted Types enforced | built-in policy |
| Same-origin CSRF checks on state-changing requests; double-submit token for no-JS form posts in a `__Host-pledge_csrf` cookie on Secure requests (`__pledge_csrf` on plain-HTTP dev; on a Secure request only the `__Host-` name is read), issued by `csrfToken()` from `pledgestack/server` | `packages/server` handler + `pledgestack/auth` (`csrf.test.ts`) | `csrf: true` |
| Brute-force protection on auth endpoints (`/login`, `/sign-in`, `/auth/*`, `/signup`, `/reset*`, …, also under `/api`) | server wiring (`auth-bruteforce-wiring.test.ts`) | `bruteForceProtection: true` |
| Server-action RPC endpoint rate limiting | `packages/server/src/rate-limiter.ts` | always on unless `rateLimit: false`; `pledge start` refuses the per-process store in production unless `rateLimit.store` is shared (`redisRateLimitStore`) or `rateLimit.allowPerProcessStore: true` declares one instance (`rate-limit-store.ts`) |
| Trusted-proxy-aware client IP (`X-Forwarded-*` only honored from trusted peers) | `trustedProxies` config | private/loopback peers only |
| Host names: only the app's own get an answer, others a 421 (DNS rebinding) | `dns-rebinding.ts` (`host-check.test.ts`) | in `pledge dev`; in `pledge start` once `siteUrl` or `allowedHosts` is set |
| Dotfile/`..` static-serving block; `/.well-known/` stays public | `packages/server/src/node.ts` | always |
| BREACH mitigation: CSRF tokens are masked with fresh bytes in every response; a request with cookies that another site may have started stays uncompressed when its response sets a credential cookie | `compression-policy.ts` | always (`compression: false` turns compression off) |
| SSRF guard on the server's `fetch`, and Node's permission model | `runtime-security.ts` (`runtime-security.test.ts`) | in `pledge start`; off with `unsafe.ssrfGuard: false` or `unsafe.nodePermission: false` |
| Egress allowlist: server code reaches only the hosts it declares | `egressDecision` in `runtime-security.ts` | in `pledge start` when every network grant names a host, or with `egress.enforce: true`. The bare `net` grant app code has outside `strict` leaves it off |
| `redirect()` open-redirect allowlist | `allowedRedirects` config | relative/same-origin only |
| Isolation headers: COOP `same-origin-allow-popups`, CORP `same-origin`, restrictive `Permissions-Policy`; COEP `credentialless` under `security: 'strict'` | `isolationDefaults` in `security-headers.ts` (`isolation-headers.test.ts`) | **opt-out per header**: `isolationHeaders: { coop, corp, coep, permissionsPolicy }`, each a value or `false`. COEP is off in `standard` because it breaks third-party iframes (payment widgets) that do not send CORP/COEP. |
| CSP / Trusted Types violation reports at `/__pledge__/csp-report` (rate-limited, query strings stripped, grouped) | `csp-reports.ts`; summary in `<outDir>/csp-reports.json`, shown by `pledge doctor` | always |

## 2. `security: 'strict'` profile

```ts
// pledge.config.ts
export default defineConfig({ security: 'strict' });
```

Strict mode is for regulated / high-threat deployments. It changes config
**resolution**, not just runtime behavior:

- **Hard error** if the config explicitly disables a protection:
  `securityHeaders: false`, `csrf: false`, `bruteForceProtection: false`,
  `cspReportOnly: true`, `allowedHosts: ['*']`, `supplyChain: 'off'`,
  `rateLimit: false`, or any
  `unsafe.*` key.
- **Hard error** if a `session` block is configured without a resolvable
  secret (`session.secret` or `PLEDGE_SESSION_SECRET`), or without a
  revocation-capable store (`session.store` unset or `'memory'`).
- Forces `supplyChain: 'strict'` — the build-time secret-pattern + license
  scan fails the build on findings.
- Enables rate limiting scoped to mutations when not configured:
  `{ maxTokens: 60, refillRate: 5, methods: ['POST','PUT','PATCH','DELETE'] }`
  — protects state-changing endpoints without throttling page views. The
  `methods` option is available on `rateLimit` in any profile.
- Reading raw request input (`req.params`, `req.query`, `req.cookies`,
  `params()`, `searchParams()`, `cookies()`, `headers()`) throws: read it
  through a schema ([checked request input](#checked-request-input)).
- `pledge build` ignores `PLEDGE_ALLOW_VITE_BUILD` — an env var alone cannot
  weaken the production bundler policy.

The philosophy: under strict, weakening a control is an error to fix, not a
warning to scroll past.

## 3. Threat model

### In scope (framework defends)

- **Session/cookie attacks** — fixation (regeneration on privilege change),
  tampering (HMAC-SHA256 / AES-256-GCM), fixation+replay (TOTP replay guard),
  credential brute force (lockout with exponential backoff + endpoint
  rate limits).
- **Web injection** — reflected/stored XSS (sanitizers + nonce CSP +
  Trusted Types helpers), HTML/JSON-LD escaping in renderers, XML injection
  in SAML.
- **Request forgery** — CSRF same-origin checks + tokens, SSRF via
  `isSafeUrl`/`createSafeFetch`, open redirects via `allowedRedirects` /
  `validateRedirect`.
- **Transport/header attacks** — security headers, HSTS, host-name checks
  against DNS rebinding (in `pledge start` once the app names its hosts),
  BREACH (masked tokens, compression policy).
- **Prototype pollution / NoSQL injection** — key sanitizers drop
  `__proto__`/`constructor`/`prototype`.
- **Resource exhaustion** — bounded LRU caches, pruned rate-limit buckets,
  request timeouts, ReDoS guards (`redos.ts`).
- **Supply chain (framework itself)** — checksum-verified binary install
  (fail-closed), cosign keyless signing on pledgepack's release artifacts,
  npm provenance configured in the release workflow, SBOM generation, `deny.toml` in the `pledgepack` repo.
- **Observability for security** — `AuditLogger`, request IDs, metrics
  (Prometheus labels escaped).

### Out of scope (application responsibility)

- **Authorization logic** — RBAC/ABAC primitives exist; correct policy is
  the app's.
- **OAuth claim enforcement** — `OAuthManager` rejects a login when the IdP
  returns `email_verified: false` (`requireEmailVerified`, default `true`).
  Providers that omit the claim (GitHub) pass through; checking those, and
  any other claim, is the app's job.
- **Secrets management** — `envSchema` validates presence at boot; storage,
  rotation cadence and KMS integration are operational concerns.
- **Denial of service at L3/L4** — use a CDN/edge; framework rate limits
  are L7 application limits.
- **Compromised dependencies** — `supplyChain` scans patterns/licenses;
  it is not a vuln DB. Run `pnpm audit` (or your package manager's
  equivalent) in CI; `pledge upgrade --security` installs fixes for known
  advisories.

## 4. Cryptographic policy

### Algorithms used

| Purpose | Primitive | Notes |
| --- | --- | --- |
| Password hashing | scrypt N=2^15, r=8, p=1, 64-byte key | self-describing `scrypt$N$r$p$salt$hash` format |
| Session integrity | HMAC-SHA256, purpose-bound | `timingSafeEqual` compare; secrets of 32+ characters (boot refuses shorter) |
| Session confidentiality (opt-in) | AES-256-GCM, key via scrypt(secret, fixed salt), N=2^14, r=8, p=1 | `encrypt: true`; `e1.` token format |
| Session revocation (opt-in) | server-side `jti` record in `SecurityKeyValueStore` | see §5 |
| Signing-key rotation | `previousSecrets[]`, or a `keyring` | verify-any / sign-primary |
| API keys | hashed storage + rotation manager | `api-key*.ts` |
| JWT | RS256 or ES256 (+ JWKS; the 384 and 512 variants must be allowed explicitly; refresh tokens refused unless `tokenType: 'refresh'`) | `jwt.ts` |
| WebAuthn | own CBOR parser, UV flag enforced | `webauthn*.ts` |
| SAML | RSA verify over C14N-subset canonicalized XML | fail-closed; see limitations |
| CSRF/OAuth/verification tokens | HMAC-signed `base64url.signature` or `randomBytes` | each MAC covers a purpose label (`token-purpose.ts`), so one kind of token never verifies as another |

### Policy on in-house crypto

PledgeJS implements some cryptographic *constructions* in-house
(token formats, SAML verification, WebAuthn CBOR) on top of `node:crypto`
primitives. The rules:

1. **Never implement primitives** (ciphers, curves, hashes) — always
   `node:crypto`. In-house code is limited to *constructions* (formats,
   parsing, protocol glue).
2. **Fail closed** — any verification path returns false/null on anything
   it cannot positively verify (SAML, JWT `typ`, TOTP replay, geo).
3. **Constant-time compares** everywhere a secret-derived value is checked.
4. **Prefer audited libraries at the highest assurance level** — for SAML
   specifically, use `await createXmlCryptoVerifier()` in production. It
   delegates to `@node-saml/xml-crypto`, which you install yourself; the
   built-in verifier implements a C14N subset.
5. **External audit** — the `pledgestack/auth` surface is a roadmap item
   for an independent review before 1.0; treat that as the bar for
   "cybersecurity-grade" claims in marketing.

## 5. Sessions: stateless vs. revocable

<!-- docs-example: compile-only — needs a Redis server -->
<!-- docs-example-setup
declare const config: { session: Parameters<typeof createSessionManager>[0] };
-->
```ts
// pledge.config.ts — config-driven sessions. createSessionManager resolves
// the store ('memory' | 'redis' | {url} | SecurityKeyValueStore) and falls
// back to the PLEDGE_SESSION_SECRET env var.
export default defineConfig({
  session: {
    store: 'redis',              // or { url }, or a {get,set,delete} store
    encrypt: true,
    cookie: { sameSite: 'strict' },
  },
});

// app/auth.ts
import { createSessionManager } from 'pledgestack/auth';
export const sessions = await createSessionManager(config.session);
```

Or construct `SessionManager` directly:

<!-- docs-example: compile-only — needs a Redis server -->
<!-- docs-example-setup
declare const redis: { get(k: string): Promise<string | null>; set(k: string, v: string, mode: 'PX', ttl: number): Promise<unknown>; del(k: string): Promise<unknown>; eval(script: string, keys: number, ...args: (string | number)[]): Promise<unknown> };
declare const req: import('pledgestack-shared').PledgeRequest;
declare const secret: string, oldSecret: string, userId: string, oldToken: string, token: string;
declare const d: import('pledgestack-auth').SessionData;
-->
```ts
// Stateless (default) — HMAC cookie, no server record. Cannot be revoked
// early; expiry + key rotation are the only invalidation.
const stateless = new SessionManager({ secret });

// Revocable — jti recorded in a store; logout/compromise actually works.
const sessions = new SessionManager({
  secret,
  previousSecrets: [oldSecret],        // zero-downtime key rotation
  encrypt: true,                       // AES-256-GCM payload
  store: createSecurityStore({
    get: (k) => redis.get(k),
    set: async (k, v, ttl) => { await redis.set(k, v, 'PX', ttl ?? 0); },
    delete: async (k) => { await redis.del(k); },
    // Failed sign-ins on several servers all count (INCREMENT_LUA is in pledgestack/auth).
    increment: async (k, ttl, extend) => Number(await redis.eval(INCREMENT_LUA, 1, k, ttl, extend ? 1 : 0)),
  }),
});

await sessions.issueSessionCookie({ userId });      // login
await sessions.getSessionAsync(req);                // request path (honors revocation)
await sessions.regenerateSessionAsync(oldToken, d); // privilege change — kills old
await sessions.destroySession(token);               // logout — revokes + clears cookie
await sessions.revokeAllForUser(userId);            // credential compromise
```

**Gotcha:** the sync helpers (`verifySession`, `getSession`,
`sessionCookie`, `regenerateSession`) keep working for backward
compatibility but do NOT touch the store. With a store configured, use the
`Async` variants on the request path or revocation is not honored.

### Account-takeover protections

`pledgestack/auth` ships three defences (ROADMAP-2 goal 154,
`packages/auth/src/account-takeover.test.ts`):

- **Credential stuffing**: `CredentialStuffingDetector` blocks a source
  (an IP or IP prefix) that fails logins against more than 5 different
  accounts, or more than 30 times, in 15 minutes. Use it next to
  `AccountLockoutManager`, which only sees one account at a time. Give a
  blocked source the same response as a wrong password. Account names and
  sources are hashed before they are stored.
- **Breached passwords**: `validateNewPassword(password, validatePasswordStrength)`
  also checks the password against the Have I Been Pwned range API. This is
  **on by default**; pass `{ breachedCheck: false }` to turn it off.
  *Privacy note:* the server sends only the first 5 hex characters of the
  password's SHA-1 hash to `api.pwnedpasswords.com` (k-anonymity), with
  response padding on. The service sees neither the password nor its full
  hash, nor which of the ~800 hashes in the reply matched. It does see your
  server's IP address and the time of the request. If the service cannot be
  reached, the check fails open (`breach.checked === false`) so sign-ups keep
  working; reject instead if your policy requires the check. Under the
  runtime egress allowlist, add `api.pwnedpasswords.com` to `allowedHosts`
  or turn the check off.
- **New devices**: `NewDeviceNotifier.onLogin({ userId, deviceId })` calls
  your `notify` callback (email, push) the first time an account signs in
  from a device id it has not seen in 180 days. It stores HMACs of
  `(userId, deviceId)` only. The notice carries the user agent and the IP
  truncated to /24 (IPv4) or /48 (IPv6).

Forms add their own layers: `action({ protect })` with `<Form guard>`
checks a signed single-use form token, a honeypot, a minimum fill time,
proof of work that gets harder after failures, per-form rate limits and
lockouts, and refuses fields outside the form. See
[hardened forms](guides/hardened-forms.md).

## 6. Deployment checklist (high-security)

- [ ] `security: 'strict'` in `pledge.config.ts`
- [ ] `SessionManager` with `store`, `encrypt`, and `previousSecrets`
      rotation procedure documented
- [ ] `rateLimit.store` set to a shared store (`redisRateLimitStore`) when
      more than one instance runs
- [ ] `trustedProxies` set to your ingress IPs (or client IPs are
      untrusted-network-derived)
- [ ] `envSchema` declares every required secret (fails fast at boot)
- [ ] `allowedRedirects` lists external OAuth/IdP hosts only
- [ ] Your own contact in `public/.well-known/security.txt` (the starter's
      `security@example.com` is never published; served
      automatically)
- [ ] `pledge build` run with `supplyChain: 'strict'` in CI
- [ ] HTTPS termination + HSTS (auto when the request is HTTPS)
- [ ] External audit / pentest scheduled for the `pledgestack/auth` surface

## 7. Known residual risks

See [`docs/status/STATUS.md`](status/STATUS.md#known-limitations) (known
limitations). Among them: the built-in SAML C14N is a subset (use the
`@node-saml/xml-crypto` verifier at highest assurance), the Linux seccomp
filter is loaded only through bubblewrap (not `landrun`) and no CI job runs a
server under it yet, and pledgestack 0.3.0 and create-pledge-app 0.2.0 were
published without a provenance attestation. The release workflow was corrected
since; `npm audit signatures` shows what your installed version carries.

## 8. Exploit-class table

The security roadmap as a table (ROADMAP goal 33, Fid's
`security-roadmap.md` format): **exploit class → mechanism → test that must
fail → status**. A class is `covered` only when every test it names exists
and runs in CI; `partial` means the mechanism exists but does not yet reach
every sink or input; `open` means planned.

Machine-checked by `scripts/check-exploit-table.mjs` (CI): every `covered`
row must name at least one existing test, every named test must exist, and
the IDs must match the "Exploit classes" list in `SECURITY.md`.
`pledge qualify` turns this table into JSON evidence (goal 50).

| ID | Exploit class | Mechanism | Test that must fail | Status |
| --- | --- | --- | --- | --- |
| `xss` | Cross-site scripting (XSS) | `SafeHtml` typed HTML sinks (`html` tagged template, `unsafeHtml`); Trusted Types CSP with the framework `pledge` policy; sink audit of `innerHTML`/`dangerouslySetInnerHTML` | `packages/shared/src/safe-html.test.ts`, `packages/server/src/typed-sinks.test.ts`, `packages/shared/src/sink-audit.test.ts`, `packages/client/src/trusted-types.test.ts`, `typetests/safe-types.typetest.ts` | covered |
| `sql-injection` | SQL injection | `sql` tagged template; `DatabaseAdapter.query()` takes only `SqlQuery` | `packages/shared/src/sql.test.ts`, `packages/server/src/typed-sinks.test.ts`, `typetests/safe-types.typetest.ts` | covered |
| `open-redirect` | Open redirect | `SafeUrl` for `redirect()`, `Location` headers and guards; `validateRedirect` + `allowedRedirects` | `packages/shared/src/safe-url.test.ts`, `packages/auth/src/open-redirect.test.ts`, `packages/server/src/typed-sinks.test.ts` | covered |
| `path-traversal` | Path traversal | `SafePath` for static serving, image sources, SEO file reads and uploads; dotfile block | `packages/shared/src/safe-path.test.ts`, `packages/server/src/static-security.test.ts`, `packages/server/src/typed-sinks.test.ts` | covered |
| `csrf` | Cross-site request forgery | Same-origin checks on every write to a route, action or form and on WebSockets, with or without cookies; form tokens. One route can opt out, with a reason | `packages/server/src/cross-site.test.ts`, `packages/server/src/action-security.test.ts`, `packages/auth/src/csrf.test.ts` | covered |
| `secret-leak` | Secret leak to the client | `Secret<T>` (throws on serialization, redacted in logs); client-bundle secret/server-only detection in the pledgepack module graph | `packages/secret/src/secret.test.ts`, `packages/bundler-pledgepack/src/contract.test.ts` | covered |
| `unvalidated-input` | Unvalidated input | `Untrusted<T>` request inputs (`req.input`, `untrustedInput()`) read through `validate(schema, input)`; pages export `input` schemas; raw reads throw under `security: 'strict'`, warn in `pledge dev`, and are lint errors in every starter | `packages/shared/src/untrusted.test.ts`, `packages/server/src/typed-sinks.test.ts`, `packages/server/src/checked-input.test.ts`, `packages/kit/src/validate-kit-schemas.test.ts`, `packages/eslint-plugin-pledge/src/raw-input-flow.test.ts`, `packages/create-pledge-app/src/starters.test.ts` | covered |
| `supply-chain` | Supply-chain module abuse | Capability manifests (`export const capabilities`), build-time enforcement in pledgepack, runtime egress allowlist, Node permission model in `pledge start` | `packages/bundler-pledgepack/src/contract-fixtures.test.ts`, `packages/server/src/runtime-security.test.ts` | covered |
| `ssrf` | Server-side request forgery | `createSafeFetch`/`serverFetch` (private-address block, DNS pinning, per-hop re-validation) | `packages/auth/src/ssrf-fixes.test.ts` | covered |
| `dns-rebinding` | DNS rebinding | `pledge start` and `pledge dev` answer only to `siteUrl`'s host, `allowedHosts`, `localhost` and IP addresses, pages and WebSockets alike; others get a 421. An app that sets neither is not checked in production, and is told so | `packages/server/src/host-check.test.ts`, `packages/server/src/dns-rebinding.test.ts` | covered |
| `brute-force` | Brute force | Lockout on auth endpoints that counts guesses sent at once and by several servers; rate limiting on the action endpoint; `pledge doctor` names sign-ins outside the guard | `packages/server/src/rate-limiter.test.ts`, `packages/server/src/auth-bruteforce-wiring.test.ts`, `packages/auth/src/lockout.test.ts`, `packages/cli/src/commands/doctor-signin.test.ts` | covered |
| `tenant-leak` | Tenant data leak | Tenant scope in every repository call; raw queries on a tenant's table are refused unless they name the tenant or say `acrossTenants(reason, …)`; cache entries, jobs, files, links and webhooks belong to a tenant; Postgres row-level security with `rowSecurity: true` | `packages/kit/src/tenancy.property.test.ts`, `packages/shared/src/tenant-guard.test.ts`, `packages/server/src/tenant-cache.test.ts`, `packages/kit/src/tenant-separation.test.ts`, `packages/kit/src/row-security.pg.test.ts`, `packages/create-pledge-app/src/starter-tenants.test.ts` | covered |

### One customer's data for another

A table made with `defineSchema(…, { tenantColumn: 'tenant_id' })` holds rows
of several customers. What keeps them apart:

| Where | What happens |
| --- | --- |
| `createRepository()` | Every call takes a `TenantScope`, made on the server from the session |
| A `sql` query | Refused (`TenantQueryError`) before it runs, unless each such table is limited to a tenant in its conditions |
| `cachedFetch`, `serverCachedFetch`, `unstable_cache` | The tenant of the request is part of the key. `shared: true` says that everyone gets the same answer |
| `job.enqueue()` | The job remembers the tenant, and its handler runs as that tenant. The dashboard and Retry show a tenant only its own; `tenant: 'all'` is for the people who run the platform |
| Uploads and signed links | `createUploader({ tenant })` stores in a folder of the tenant; a link to such a file is signed for that tenant, and `downloadHandler({ tenant })` refuses it to others |
| Postgres | With `rowSecurity: true` the database hides the other rows by itself |

```ts
import { acrossTenants, createRepository, defineSchema, f, openSqlite, sql, tenantScope } from 'pledgestack/kit';

const Note = defineSchema('notes', { id: f.id(), text: f.string() }, { tenantColumn: 'tenant_id' });
const db = await openSqlite(':memory:');
await db.exec(Note.createTableSql('sqlite'));
const tenant = tenantScope('acme');  // in an app: from the session
const { id } = await createRepository(db, Note).create(tenant, { text: 'hello' });

await db.query(sql`SELECT * FROM notes WHERE id = ${id}`).catch((e) => console.log(e.name));  // TenantQueryError
await db.query(sql`SELECT * FROM notes WHERE tenant_id = ${tenant.tenantId} AND id = ${id}`);
// SAFETY: the platform's own monthly bill, behind the operator permission
await db.query(acrossTenants('monthly bill', sql`SELECT tenant_id, COUNT(*) FROM notes GROUP BY tenant_id`));
```

The guard reads the text of the query. It asks that a tenant is named, not
which one: take the id from the session, never from the request. It knows the
tables whose schema module is loaded, and does not look into views, functions
or `db.exec()`.

**In Postgres too.** `rowSecurity: true` puts a policy into
`createTableSql('postgres')`; for a table that exists, `rowSecuritySql(table,
column)` gives the statements for a migration. The adapter then runs each query
in a transaction that carries the tenant: that of the repository call, of
`forTenant(db, scope)`, or of the request. A query without one is refused, and
one for another tenant finds nothing. It costs three short round trips per
query, or one per transaction when you group them. Superusers and roles with
`BYPASSRLS` skip every policy: connect the app as another role, and add
`assertRowSecurity(db)` to the readiness checks. Other database clients have to
set `pledge.tenant` themselves.

### Checked request input

Everything a visitor sends goes through a schema before the app uses it. A
schema is one of `pledgestack/kit` (`defineSchema`, `f.*`,
`defineSearchParams`), any object with `safeParse` or `parse`, or a
predicate (`(v: unknown): v is T => …`).

| Where | How |
| --- | --- |
| Page | `export const input = { params, searchParams }`: the component gets the checked values. Refused params are a 404, refused search params a 400, both before the page runs |
| Route handler, loader, action | `validate(schema, req.input.params)`; also `query`, `headers`, `cookies` and `body` |
| Form post in a web handler | `Schema.parseForm(await request.formData())` |
| One cookie | `cookie('theme', schema)`: the checked value, or `undefined` when it is absent or refused |
| Anywhere on the server | `validate(schema, untrustedInput().cookies)` |
| Any other value from outside | `validate(schema, untrusted(value))`, or `untrusted(value, 'text')` for text that stands for a number or a checkbox |

```tsx
import type { PageInputProps } from 'pledgestack';
import { defineSchema, defineSearchParams, f, sp } from 'pledgestack/kit';

export const input = {
  params: defineSchema('order_params', { id: f.string({ max: 64 }) }),
  searchParams: defineSearchParams({ page: sp.int({ min: 1 }).default(1) }),
};

export default function OrderPage({ params, searchParams }: PageInputProps<typeof input>) {
  return <h1>Order {params.id}, page {searchParams.page}</h1>;
}
```

`generateMetadata` runs with the same address, after the check, but receives
the params as text.

**The raw values.** `req.params`, `req.query`, `req.cookies` and the
`params()`, `searchParams()`, `cookies()` and `headers()` helpers still
return plain values by default, and are deprecated: `pledge dev` names each
route that reads them, once. With `security: 'strict'` reading them throws a
`RawInputError` that names the `validate()` call to use, and `pledge build`
stops with a list of the helper calls it finds. Setting a cookie
with `cookies((jar) => …)` works in both.

**What strict mode does not see.** A web handler's own `Request` is the
platform's object, so `request.formData()`, `request.json()`,
`new URL(request.url).searchParams` and `request.headers` always give raw
values. The lint rule `pledge/no-unvalidated-input` reports the first three
when they do not reach a schema, and page `params` and `searchParams` without
an `input` export. It does not follow `request.headers.get()`, nor values
handed to a function in another file.

The rule is in the plugin's `recommended` set, which every starter uses
(`npm run lint`):

```js
import pledge from 'pledgestack/eslint-plugin';
export default [...pledge.configs.recommended];
```

To have the compiler enforce it too, type a handler's request as
`UntrustedRequest`: it has no raw fields. `defineApiRoute(handler,
{ validate })` hands its handler one. `typetests/untrusted-request.typetest.ts`
and `packages/eslint-plugin-pledge/src/untrusted-input-lint.test.ts` keep the
types and the rule in agreement.

### Escape hatches

`unsafeHtml`, `unsafeSql`, `unsafeUrl`, `unsafePath`, `unsafeUnwrap` and
`acrossTenants` require a justification string. `pledge audit` lists them, together with
`dangerouslySetInnerHTML`, raw SQL string queries, DOM HTML sinks, relaxed
CSP sources, granted capabilities and config opt-outs, and exits 1 for any
without a `// SAFETY: <reason>` comment on the same or the previous line.
The ESLint rule `pledge/require-safety-comment` reports the same findings.

### Who can do what

`pledge report access` lists every action, query, server function, API
route method and page with what protects it: the permission it declares or
asserts, the sign-in check found in its code (followed into the app's own
helpers, layouts and `middleware.ts`), signature checks for webhooks, tenant
scoping and the audit log. It prints the role matrix with wildcards expanded,
and exits 1 for a write with no guard, a permission no role grants, or
`csrf: false`; `--check` also fails on warnings (an action with no declared
permission, `audit: false`, a computed permission). The analysis is static and
reports the evidence it found for each entry, so a reviewer can check it.
Output: `.pledge/report/access.json`, or `--json` / `--markdown` to stdout.

### The compliance report

`pledge report` puts the answers a security reviewer or data protection
officer asks for into one JSON document, `pledge-report/v1`
(`.pledge/report/report.json`, with `report.md` for a pull request and
`report.html`, a self-contained page to print and sign; it shows the
SHA-256 of `report.json`, so a signature covers exact data): access control, personal data, where it can
flow, outbound hosts, dependency capabilities against
`pledge-capabilities.lock.json`, the exploit-class rules (in the framework
repository), escape hatches, the protections in force, and the last build.
Each section reuses the command above that owns it and has a status (pass,
warn, fail or skipped). It exits 1 on any error; `--strict` also fails on
warnings, for CI. Byte-for-byte build proof stays with `pledge verify`.

`pledge report --diff <ref>` compares the app at a git ref with the working
tree and lists only what changed for security: a new action or route and how
it is guarded, a permission or sign-in check removed, a role that gained a
grant, a personal field that lost its encryption, a new outbound host, a
dependency that gained a capability, a new escape hatch or opt-out. Changes
that loosen a protection are marked for review first. `--markdown` prints
it as a pull-request comment (it starts with `<!-- pledge-report-diff -->`, so
a CI job can update its comment in place). It exits 1 only for errors the
change introduces, so a pull request is not blocked by older findings.

### Sign-off and attestation

A reviewer signs the digest `report.html` shows on its sign-off block (the
SHA-256 of `report.json`). Three commands keep that signature tied to the code
and to what runs:

- `pledge report --against signed-report.json --digest sha256:…` lists what
  changed, for security, since the signed report (it refuses a copy of the
  report whose digest is not the signed one).
- `pledge report attest`, after `pledge build`, writes
  `.pledge/__pledge__/attestation.json`: the report digest, the build digest
  (one hash over the per-file hashes `pledge start --verify` checks) and the
  commit. It refuses when the build changed after `pledge build` or the report
  describes another commit. With `PLEDGE_BUILD_SIGN_KEY` set, it is signed with
  the build's Ed25519 key.
- `pledge report verify <dir> --digest sha256:…` checks a deployed copy: the
  files match their record, the record is the attested build, the signature
  holds (and its signer is in `PLEDGE_BUILD_TRUSTED_KEYS`), and the attested
  report is the signed one. Exit 1 otherwise.

Without a signature, an attestation proves consistency, not origin: whoever can
rewrite every deployed file can rewrite the attestation too. Sign builds and set
`PLEDGE_BUILD_TRUSTED_KEYS` where that matters. The report files and the
attestation are written into the build output after the build, so
`pledge start --verify` neither records nor refuses them (only those names, as
documents: a script beside them is still refused).

With `publishAttestation: true`, the server also publishes the attestation at
`/.well-known/pledge-attestation.json`, along with the hashes of the files
browsers download at `/.well-known/pledge-public-files.json`. Anyone can then
run `pledge report verify --url https://site --key <public key>`. It checks the
signature and signer, fetches every client bundle and `public/` file, and
compares each with the attested build. An outsider can check only what is
served unchanged: pages are rendered per request, and server code never
leaves the server.

### For security reviewers and testers

- `pledge report --sarif report.sarif` writes the report's findings as SARIF
  2.1.0, for GitHub code scanning and other SAST dashboards. Paths are
  relative to the repository, so an app in a subfolder maps correctly.
- `pledge report access --openapi surface.json` exports the attack surface as
  OpenAPI 3.1, for Burp Suite, ZAP or Postman. It lists every route and page,
  each with its sign-in requirement, permissions, signature checks and source
  location, plus the server actions with their requirements.
- `pledge probe --url http://127.0.0.1:3000` runs dynamic checks against a
  running copy, aimed at every route and page the inventory found:
  - the sign-in each entry's code requires;
  - cross-site writes (CSRF);
  - open redirects;
  - path traversal and exposed files (`.env`, `.git`, `package.json`);
  - header injection;
  - reflected markup;
  - SSRF, detected by a canary listener on this machine that records any
    request the app makes to it;
  - stack traces in error responses;
  - security headers and cookie flags.

  `--only` picks checks and `--sarif` writes the findings for code scanning;
  exit 1 on errors. A target that is not on this machine needs `--remote`:
  probe only deployments you own. Writes are sent only as cross-site or
  signed-out requests, which a correct app refuses. An app that doesn't refuse
  them will run them, so point the probe at a test deployment.

### Tripwires

`tripwires: true` (or `{ paths, block, onTrip }`) sets decoy paths that no
visitor ever requests: `/wp-login.php`, `/.env`, `/.git/config`,
`/phpmyadmin`, cloud credential files, and others. A path the app really
serves is never a decoy. A request for a decoy is recorded and then answered
like any unknown page, so the prober learns nothing.

`actionForm()` also returns a decoy field name. Render it inside a `hidden`
wrapper: people never see the field, but form-spamming bots fill it in. A post
that fills it is recorded and answered with the same 303 a success gets, and
the action does not run.

Hits go to `onTrip`. Kit's `tripwireAuditHook(log)` records them in the
hash-chained audit log. Without `onTrip`, each hit is a warning on stderr.
With `block: <seconds>`, a client that trips gets the not-found page for
everything during that time. Clients that share an address (offices, carrier
NAT) share the block, so keep it short.

### Onion services

See [onion.md](onion.md): per-circuit rate limits, Tor's proof-of-work defense,
`http://….onion` origins and cookies, fewer identifying headers, no clearnet
loads, and `pledge qualify --no-js`.

### Security without the trade-offs

Each hardened default used to cost something. These changes keep the
protection and remove the cost.

- **Writes from clients that strip `Origin` and `Sec-Fetch-Site`** (old
  browsers, proxies, privacy extensions) are no longer refused when they carry
  the CSRF header token. HTML pages set a readable `pledge_ct` cookie
  (`__Host-` prefixed when Secure), and the client runtime echoes it in
  `x-pledge-csrf` on every write. A cross-site page can neither read the
  cookie nor send a custom header without a CORS preflight. A request the
  browser marks cross-site is still refused, token or not.
- **A page of another site posts to one of your routes on purpose** (a sign-in
  provider with SAML or `form_post`, a payment page, an embedded form). Such a
  write is refused, also without cookies. Two ways to allow it:
  - the origin is known and sends no cookies: list it in `cors.origins`;
  - anything else: turn the check off in that `route.ts` only, and prove who
    sent the request, e.g. with a signature:

    ```ts
    // SAFETY: the bank posts the result back; verifyBankSignature checks it
    export const csrf = false;
    ```

    `pledge audit` fails without the `// SAFETY:` reason, and `pledge report`
    names such a route when it finds no signature check. Webhooks sent by a
    server need none of this: they carry neither cookies nor an `Origin`.
- **Production cookie names in plain `pledge dev`.** Chrome and Firefox keep
  Secure cookies on `http://localhost`, so the framework's own cookies use
  their `__Host-` names there too. Safari and iOS browsers do not; they keep the
  plain names, and the server prints a one-time hint to use `pledge dev --https`.
- **Compression on every page that is safe to compress.** CSRF tokens in
  pages are masked with fresh random bytes on every render (`maskCsrfToken`;
  `validateCsrfToken` unmasks), so their bytes never repeat. This covers
  hand-written `<input name="_csrf" value={token}>` fields too: the HTML
  renderer masks them, and the server masks any left in a React page. Requests that the
  browser marks same-origin or typed, and requests without cookies, are
  always compressed. Only a cookie-bearing response to a cross-site (or
  unmarked) request that sets a credential cookie stays uncompressed.
- **Shared rate limits without Redis.**
  - `sqlRateLimitStore({ query, dialect })` uses the app's own Postgres (an
    `UNLOGGED` table) or SQLite (3.35+, also Turso and D1), with one atomic
    upsert per request.
  - `denoKvRateLimitStore` and `cloudflareRateLimitStore` cover Deno Deploy and
    Workers.
  - Upstash and Vercel KV clients fit `redisRateLimitStore` as they are.
- **No inline scripts.** Route data, public env and the dehydrated query cache
  are `<script type="application/json">` data blocks, which browsers never run.
  Pages need no CSP nonce for them, and a cached page needs no script hashes.
  The dev import map still carries the nonce (dev only), and
  `createStreamingMetadata` (an opt-in core API) still emits an inline script.
- **Images are decoded outside the server process.** `pledge start` runs the
  app under Node's permission model, which refuses native modules. Resizing
  and drawing images needs one (`sharp`), so the launcher does it in a helper
  process: the app sends bytes and a fixed set of options (format, width,
  height, quality) and gets bytes back. The helper gets no app environment
  variables, and a crash in it does not stop the site. It is not itself
  sandboxed: native code cannot be. `--sandbox` puts it inside the OS sandbox
  with the rest.
- **What may be cached.** A page is sent as `public, max-age=0,
  must-revalidate` with an ETag only when the request had no cookies or
  credentials, the render read nothing about the visitor, no cookie is set,
  and the page has no form and no script. Such a page also gets no CSRF or
  action cookie. Every other page is `no-store`, as before.
- **Releases instead of hotfixes.**
  - `pledge build --release` builds into a new folder and switches a pointer
    file atomically.
  - `pledge start --reload` verifies each new release against its integrity
    record, starts it in new workers, and retires the old workers once the new
    ones listen. Requests in flight finish on the old release, and its idle
    keep-alive connections are left to close on the client side, so a
    switch resets no connections. A release that fails verification or
    crashes on startup never takes traffic. At boot, the previous release is
    served instead of a bad selected one.
  - `pledge release rollback` switches back. `pledge release status` shows
    the selected release and the one actually served, and exits 1 when they
    differ, with the reason.
  - The releases folder ignores itself in git. Pruning keeps the selected,
    previous and served releases.
  - With `--workers` above 1, rate limits need a shared store: the memory
    store counts per worker, and the server warns at start.
  - `--reload` cannot run under the OS sandbox (`--sandbox`) yet. Its workers
    run under the Node permission model, each with its own release's
    capabilities.
- **Egress approvals from what the app does.** `pledge dev` records, without
  blocking, every outbound host that `egress.allow` does not cover, with the
  route that reached it. `pledge egress` lists them (with well-known services
  labelled), and `pledge egress --write` adds them to `pledge.egress.json`,
  which the config merges into `egress.allow`. Approval becomes a one-file diff
  in the pull request. Production still enforces.
- **Security fixes skip the release wait.** `pledge upgrade --security` looks up
  advisories for the installed packages (OSV) and installs each fix. When a fix
  is younger than `minimumReleaseAge`, only that package gets an exception in
  `pnpm-workspace.yaml`, with a comment naming the advisory and the time it
  ends. The next run removes the exceptions whose time has passed. A fix
  published before its advisory still waits.
- **Runtime evidence in the access inventory.**
  - The framework's guards record that they ran: `requireAuth`,
    `requireRole`, `requireStepUp`, `verifyApiKey`, `verifyJWT`, kit
    `permissions.assert`/`guard`, action permissions and webhook signatures.
  - In `pledge dev`, and in tests with `PLEDGE_ACCESS_EVIDENCE=1`, the server
    writes per route what ran (`.pledge/access-evidence.json`).
  - `pledge report access` then marks each route and page `code` (proven in
    the source), `observed` (seen at run time only) or `unknown`.
  - A write whose check only shows at run time is a warning
    (`ACCESS_GUARD_RUNTIME_ONLY`), not an unguarded-write error.
  - A guard in the code that never ran on a successful request is reported
    (`ACCESS_GUARD_NOT_OBSERVED`).
  - The evidence covers only the paths that dev and the tests exercised.
