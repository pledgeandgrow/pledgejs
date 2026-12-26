# SECURITY-100 — PledgeJS Security Roadmap

100 hardening goals for the framework layer. This file is the **sibling of
`pledgepack/docs/SECURITY-100.md`** — the two are meant to be read and
maintained together, because the security boundary runs straight through both
repos: PledgePack owns the bundler/toolchain side, PledgeJS owns the
framework/runtime side.

Cross-repo goals are marked `⇄ PP-N` where `N` is the owning goal number in
the pledgepack document.

Legend: `[ ]` open · `[~]` partial · `[x]` done.

Paths are inside `packages/` (`auth/src/oauth.ts` is
`packages/auth/src/oauth.ts`). Entries describe the code when the goal was
closed. The `rust-*`, `hybrid-ssr` and `psx` files, the Vue, Svelte and Solid
renderers, `cli/playground.ts` and `integrations-fallback.ts` named below were
removed in 0.3.

**Baseline** (verified in [`AUDIT-STATUS.md`](../AUDIT-STATUS.md), not re-listed as goals): scrypt
auth, PKCE, fail-closed SAML subset, RS256/ES256/JWKS JWT, TOTP replay guard,
account lockout, CSRF fail-closed on actions, action-token gate, content-type
allowlist + `deepSanitize` on action args, right-to-left XFF resolution,
NoSQL/SQL sanitizers, rate limiting, WS auth, metrics Bearer gate, dns-rebinding
guard, CSP nonce + SRI stamping (`applyScriptSecurity`), `\u003c` JSON escaping
in bootstrap scripts, metrics/Prometheus escaping, JSON-LD escaping.

---

## A. SSR, hydration & HTML output

1. [x] **Escape `metadata.title` everywhere.** `rsc.ts` and `rust-ssr.ts`
   now use `escapeHtmlShared` on `route.metadata.title`; `rust-ssr.ts`'s
   manifest/boundary JSON blocks also go through `escapeJsonForScript`
   (same sink class). Regression test: `core/src/render/title-escape.test.ts`.
2. [x] **Audit every `innerHTML`/`dangerouslySetInnerHTML` sink.**
   Catalog: `navigation.ts` (sanitized seam — goal 3); renderer-vue/svelte/
   solid `root.innerHTML = ctx.content` consume that same sanitized stream;
   `dev-toolbar.ts` fully escaped (goal 9); `error-overlay.ts` textContent-only
   (goal 8); `server/transform.ts` generated-MDX `dangerouslySetInnerHTML` is
   framework-emitted content (trusted by construction); `rust-hydration.ts`
   only *reads* `root.innerHTML` in generated code. **Fixed:** `cli/playground.ts`
   `renderTab` interpolated attacker-controlled .psx names/types into
   `innerHTML` + `onclick` (dual-context XSS) — now DOM construction;
   `advanced-hooks.ts` `DehydrateState` emitted raw `JSON.stringify` via
   `dangerouslySetInnerHTML` — now `scriptSafeStringLiteral` (also restores
   the `hydrateCache` string contract). Remaining: Trusted Types policy
   deferred to ⇄ PP-4 contract work.
    2026-12-11: every remaining sink goes through `trustedHtml`/`SafeHtml` or is on a reasoned allowlist (ROADMAP goal 39).
    Test: `shared/src/sink-audit.test.ts`.
3. [x] **SPA-nav HTML sanitization seam.** `extractRootContent` parses the
   fetched document with DOMParser and passes `#__pledge_root__` through
   `sanitizeNavigationMarkup` before `innerHTML`: strips script/iframe/
   object/embed/base/meta/link elements, `on*` attrs, `srcdoc`, and
   javascript:/vbscript:/hostile-data: URLs. Tests: `navigation.test.ts`.
4. [x] **`data-pledge-props` attribute escaping.** Sole emitter is
   `client/src/pledge.ts` via React `createElement` — React attribute-escapes
   (`&quot;`, `&lt;`) so `"><script>` props cannot terminate the attribute or
   the tag; hydration parses via `getAttribute` + `JSON.parse`. Adversarial
   emit + round-trip tests: `client/src/pledge-props.test.ts`.
5. [x] **RSC/flight payload `</script>` guarantee.** New shared
   `scriptSafeStringLiteral` (JSON literal with `<` → `\u003c`) is now used at
   every inline-script embed: renderer-react flight pushes (buffered +
   streamed chunks), rust-hydration `hydrationData`/chunk paths/selectors/
   events, `DehydrateState`, streaming-metadata injector; `escapeJsonForScript`
   on every `application/json` block (manifest in server/stream/static/ppr/
   rust-html + all 4 renderers, suspense-boundary + rsc-bootstrap data).
   `manualFlightSerialize` exported for the corpus. Shared corpus test:
   `core/src/render/script-escape.test.ts`.
6. [x] **Nonced coverage audit.** Heuristic: `applyScriptSecurity` nonces
   only framework-owned scripts — external `src` under registered asset roots
   or pure-JSON `window.__PLEDGE_* = {...}` assignments; inert
   `application/json`/`ld+json` data blocks carry no nonce by design; arbitrary
   user/plugin/attacker scripts are never stamped. **Strict:** new
   `RenderSecurity.strict` (mirrors `security: 'strict'`) makes
   `applyScriptSecurity` throw on any unrecognized unnonced src-less
   executable inline script — wired through `handler.ts` (dynamic, not-found,
   and ISR/SRI-only stamping) and `pledge build`. Adversarial + impersonation
   tests: `shared/src/render-security.test.ts`. Fuzz expansion remains under
   goal J.
7. [x] **Streaming placeholder safety.** Metadata injector keeps using
   `textContent`/`setAttribute`; its title/description/extra-tag literals now
   go through `scriptSafeStringLiteral` so hostile metadata can't terminate
   the inline script (CSP nonce still stamped). Lint guard:
   `no-restricted-syntax` bans `innerHTML`/`outerHTML`/`insertAdjacentHTML`/
   `document.write`/`dangerouslySetInnerHTML` in the nine streaming render
   files (`stream`, `rsc-stream`, `streaming-metadata`, `ppr`, `rust-ppr`,
   `hybrid-ssr`, `rust-ssr`, `rust-rsc`, `flight`). Tests:
   `script-escape.test.ts`.
8. [x] **Error-overlay escaping parity.** `client/src/error-overlay.ts`
   audited — already safe: all dynamic values go through `textContent`, the
   only `innerHTML` is a `= ''` clear (the fix pledgepack needed is already
   the pattern here).
   Test: `client/src/client-audit.test.ts`.
9. [x] **Dev-toolbar DOM safety.** `dev-toolbar.ts` fixed three unescaped
   interpolations — `JSON.stringify(route.params)` (URL-derived → XSS),
   cache `tags.join()`, `revalidate` — all now `escapeHtml`'d.
   Test: `client/src/client-audit.test.ts`.
10. [x] **OG-image text handling.** Audited `server/src/og-layout.ts` +
    `server/src/og-image.ts`: every text node and attribute goes through
    `esc()`; colors are validated by `safeColor`; `fontFamily` is character-
    allowlisted; inline-SVG tag names are allowlisted (script/foreignObject/
    use/image dropped) with `on*`/`*href*` attr names dropped; `img` src is
    restricted to `data:image/*`. The `renderOgImage` path relies on React's
    own attribute/text escaping inside the `foreignObject` envelope. Tests:
    `server/src/og-layout.test.ts`, `script-escape.test.ts`.

## B. Server actions & RPC surface

11. [x] **Per-session action token.** `pledge_at` is now `v2.<iat>.<hmac>`
    where the MAC covers `iat` + a SHA-256 binding digest of the request's
    principal cookies (session and CSRF cookies, either spelling). A token
    exfiltrated from one session jar fails verification under another.
    Anonymous requests get the anonymous binding; v1 static tokens are
    rejected outright. Still stateless/ISR-safe — the cookie is re-issued
    per response, never baked into markup (`handler.ts`
    `issueActionToken`/`verifyActionToken`/`actionTokenBinding`).
    Test: `server/src/action-security.test.ts`.
12. [x] **Action token timestamp window.** Issue time is inside the HMAC
    (`pledge-action-endpoint|v2|<iat>|<binding>`); tokens older than 24h or
    future-dated are rejected before any dispatch work.
    Test: `server/src/action-security.test.ts`.
13. [x] **Action-arg size + depth caps.** Raw body byte-capped at 256 KiB
    (413), args array capped at 16 entries, JSON tree depth capped at 10 —
    all enforced *before* `deepSanitize` so hostile nesting can't push the
    recursion into stack exhaustion (`MAX_ACTION_BODY_BYTES`/
    `MAX_ACTION_ARGS`/`MAX_ACTION_ARG_DEPTH` + `jsonDepth`).
    Test: `server/src/action-security.test.ts`.
14. [x] **Action ID allowlist at runtime.** Registry membership
    (`hasServerFn`/`getServerAction`) is checked *before* the body is even
    parsed; unknown ids get a uniform 404 `"Unknown action"` with no id
    echo. CSRF runs before the allowlist so cross-site probes can't
    enumerate ids through 404-vs-403.
    Test: `server/src/action-security.test.ts`.
15. [x] **Server-fn side-channel audit.** Verified + hardened: production
    bodies are generic `"Server function failed"`/`"Action failed"` (dev
    keeps the real message); the pre-dispatch allowlist removes the
    "not-found vs threw" distinguishability entirely — an unknown id can
    never reach dispatch.
    Test: `server/src/action-security.test.ts`.
16. [x] **`server-only` enforcement e2e.** The marker was previously an
    orphan — unreachable via any package export. Wired `./server-only` into
    both `pledgestack-server` and `pledgestack` (new `cli/src/server-only.ts`
    entry) export maps, so `import 'pledgestack/server-only'` resolves.
    Eval-time proof: a vite *client* bundle whose page imports the marker
    emits a chunk that throws `Client Component module` on eval
    (`bundler-vite/src/adapter.test.ts`, `server/src/action-security.test.ts`).
    Build-time proof (2026-12-12, pledgepack 0.6.0): a client island importing
    a module marked `import 'pledgestack/server-only'` is refused with
    PP-BND-001 (policy `server_only.markers`, `bundler-pledgepack/src/contract.test.ts`
    "lists the contract secret and server-only markers"; real binary:
    `scripts/contract-e2e.mjs` "v3 server-only-marker: exit 3, PP-BND-001",
    fixture `fixtures/contract-app/v3/server-only-marker`).
17. [x] **Action result serialization.** Both dispatch paths now return
    `JSON.stringify({ result: deepSanitize(result) })` — own-property
    `__proto__`/`constructor`/`prototype` keys in return values are stripped
    before they can pollute client-side merges. Response stays a JSON body
    (not embedded in HTML), so `</script>` in result strings can't break out.
    Test: `server/src/action-security.test.ts`.
18. [x] **RPC endpoint OPTIONS/method lock.** Non-POST to
    `/__pledge__/action` short-circuits before middleware/CSRF: 405 +
    `Allow: POST` for other methods, 204 + `Access-Control-Allow-Methods:
    POST` for OPTIONS (previously fell through to routing).
    Test: `server/src/action-security.test.ts`.
19. [x] **Action rate-limit key entropy.** Two buckets now: coarse
    `action:<client>` endpoint cap (4× maxTokens) plus per-action
    `action:<client>:<actionId>` at the configured limit — a hot action
    exhausts only its own sub-bucket.
    Test: `server/src/action-security.test.ts`.
20. [x] **Action audit log hook.** `PledgeConfig.actionAudit?:
    (event: ActionAuditEvent) => void` — emitted once per terminal outcome
    (server-fn/action/unknown) with actionId, clientIdentifier, ok, status,
    durationMs. Hook exceptions are swallowed so an audit sink can never
    break the request it observes. (`config.security.actionAudit` couldn't
    exist as specified — `security` is a string profile, not an object —
    so the hook is a top-level config field, consistent with `rateLimit`.)

**Section B tests:** `server/src/action-security.test.ts` (token issuance/
binding/expiry/malformed, caps, allowlist, prod error bodies, result
sanitization, method lock, per-action buckets, audit hook, marker eval) and
`bundler-vite/src/adapter.test.ts` (client-bundle `server-only` e2e).

## C. Auth, sessions & identity

21. [x] **Store-backed sessions by default in strict mode.** `resolveConfig`
    throws when `security: 'strict'` meets a configured `session` with no
    store or `store: 'memory'` — strict requires a revocation-capable
    (`redis`/custom `SecurityKeyValueStore`) store. Apps that never configure
    sessions are unaffected. `shared/src/config.ts`, test in `config.test.ts`.
22. [ ] **Dedicated XML-DSig library for SAML.** The exclusive-C14N subset is
    documented fail-closed — swap to a maintained dsig lib for
    highest-assurance SSO (open item in `docs/status/STATUS.md`, known limitations).
    2026-12-12: `createXmlCryptoVerifier()` delegates to
    `@node-saml/xml-crypto` when installed (`auth/src/saml-delegation.test.ts`);
    making it the default needs the package in the lockfile (not there; no
    download in this pass) and a dependency review (ROADMAP goal 54).
23. [x] **`__Host-` cookie prefix.** `__pledge_session` auto-adopts
    `__Host-pledge_session` whenever `Secure` + `Path=/` + no `Domain`
    (`SessionManager#sessionCookie`, tests in `session.test.ts`);
    `secure: false` or a `Domain` config keeps the plain name. Since
    2026-12-12 the action token follows: `__Host-pledge_at` (Secure, Path=/,
    no Domain) on every https request and under `NODE_ENV=production`
    (TLS-terminating proxy), and only that name is accepted there; plain-HTTP
    dev keeps `pledge_at`. Tests: `server/src/action-security.test.ts`
    ("uses __Host-pledge_at …" ×2), browser `e2e/security/security.spec.ts`
    "Cookie flags". The CSRF double-submit cookie follows the same rule since
    2026-12-14: `__Host-pledge_csrf` when Secure, `__pledge_csrf` on plain
    HTTP, and on a Secure request only the `__Host-` name is read
    (`auth/src/csrf.test.ts` "on https reads only __Host-pledge_csrf …",
    ROADMAP goal 53).
24. [x] **`requireEmailVerified` default-on.** An OAuth login
    is refused when the provider answers `email_verified: false`; opt out with
    `requireEmailVerified: false` on the provider or on `OAuthManager`. A
    provider that omits the claim passes: check it yourself.
    `auth/src/oauth.ts`, tests updated in `oauth-email-verified.test.ts`.
25. [x] **Session secret rotation runbook + CLI.** `pledge auth rotate-secret`
    generates a fresh 256-bit secret and prints the zero-downtime recipe;
    `PLEDGE_SESSION_PREVIOUS_SECRETS` (comma-separated) merges into
    `previousSecrets` with the current secret first. `cli/src/commands/auth.ts`,
    `auth/src/session-factory.ts` — env-rotation test in
    `session-factory.test.ts` (old cookies verify, new issues use the new
    secret).
26. [x] **AES-GCM key derivation hygiene.** Pinned `scrypt(N=2^14, r=8, p=1)`
    constants for session `ENC_KEY_SALT` + OAuth PKCE state derivation;
    secrets under 32 characters are refused at boot, for encrypted and
    HMAC-only sessions alike; `SessionManager#destroy()` zeroizes derived key buffers.
    `auth/src/index.ts`, `auth/src/oauth.ts`, tests in `session.test.ts`.
27. [x] **WebAuthn extension allowlist.** `REQUESTED_EXTENSIONS` is empty —
    the options builders request no extensions, and any
    `clientExtensionResults` a response carries triggers a deduped
    `console.warn` and is ignored. `auth/src/webauthn.ts`, tests in
    `webauthn.test.ts`.
28. [x] **JWT `alg`/`kid` confusion tests.** Corpus in `jwt.test.ts`: HS256
    tokens rejected under the asymmetric allowlist, `alg: none` rejected,
    configured-alg mismatch rejected, `kid` path-traversal/empty values never
    resolve, a valid `kid` pointing at the wrong key can't launder a
    signature, ES256/RS256 cross-pinning rejected.
29. [x] **Brute-force backoff is distributed-safe.** `setBruteForceStore`
    swaps the counter store (`safety-net.ts`); `createRequestHandler`
    auto-wires an object-typed `config.session.store` into it so
    session/lockout share one backing store. In-memory default documented as
    per-instance. Test in `safety-net.test.ts` proves counters persist in the
    caller store.
30. [x] **`auth` package boundary lint.** `eslint.config.mjs` bans
    non-literal `import()` specifiers across `packages/auth/src` (repo-wide
    `eval`/`new Function` ban predates it). `session-factory`'s redis driver
    loader was refactored to literal specifiers + `src/declarations.d.ts`
    ambient stubs (mirrors core's optional-deps pattern).
    Test: `eslint-plugin-pledge/src/auth-boundary-lint.test.ts` (lints
    probes with the real `eslint.config.mjs`).

## D. Middleware, headers & request pipeline

31. [x] **Internal-header stripping.** `stripInternalRequestHeaders` runs
    at the top of `innerHandler` — drops inbound `x-pledge-*`/`x-middleware-*`
    (allowlist: `x-pledge-action-id`, validated against the action registry).
    `stripInternalResponseHeaders` in `finalizeResponse` keeps internal
    markers (`x-pledge-og*`) off the wire. Tests: `internal-headers.test.ts`.
32. [x] **Trusted-proxy misconfig detection.** `resolveClientIdentifier`
    warns once per process when `trustedProxies` is configured but the
    direct peer matches none — XFF stays ignored (fail-safe) but the
    operator is told. `server/src/trusted-proxy.ts`, test in
    `pipeline-security.test.ts`.
33. [x] **Body-cap coverage audit.** `PLEDGE_MAX_BODY_SIZE` (default 1 MiB)
    is enforced at the socket read in `node.ts` and the edge transport in
    `edge.ts` (edge rejects a declared oversize `Content-Length` up front and
    stops reading the stream once the byte cap is crossed — previously it
    buffered the whole body before checking) — every route handler, upload,
    and middleware-executed path inherits it; the action endpoint adds its
    own 256 KiB args cap (B-13) and `handleUpload` bounds multipart
    pre-parse. No unbounded readers.
    Test: `server/src/request-pipeline-audit.test.ts`.
34. [x] **Middleware matcher ReDoS.** `assertSafeRegexSource` caps pattern
    sources at 512 chars and rejects nested-quantifier (`(x+)+`) and
    quantified-alternation (`(a|b)+`) constructs at compile time; tested
    pathnames are bounded to 2048 chars; the middleware always runs for
    longer ones. `middleware-matcher.ts`.
    Test: `server/src/pipeline-security.test.ts`.
35. [x] **Forwarded/`x-forwarded-host` discipline.** No code reads
    `x-forwarded-host` (the Netlify adapter's `x-forwarded-host` host
    fallback was removed); the node server builds request URLs from its
    bind address, and its `Host` header is only consumed by DNS-rebinding
    validation (`validateHost` allowlist): in dev, and in `pledge start` once
    `siteUrl` or `allowedHosts` is set.
    Test: `server/src/request-pipeline-audit.test.ts`.
36. [x] **Content-type confusion in middleware.** Audit: the single
    content-type gate (action endpoint) lowercases the header then checks
    `.includes('application/json')` — charset/casing/whitespace variants
    all normalize correctly; uploads verify magic bytes regardless of the
    declared type (E-42), so a mislabeled content-type can't gate access.
    Test: `server/src/action-security.test.ts`.
37. [x] **Header value sanitization on output.** `sanitizeHeaderValue`
    (CR/LF/CTL strip) runs on every outbound header in `finalizeResponse`
    — the single egress point all route/middleware/cookie responses pass.
    Corpus test in `pipeline-security.test.ts`.
38. [x] **`Vary` correctness.** `Vary: Origin` on reflected CORS origins,
    `Vary: Accept-Encoding` on compressed responses, `Vary: Accept` on
    content-negotiated virtual modules, `Vary: Accept-Language` on locale
    redirects. An answer with a `Set-Cookie` (route, middleware or
    framework) is `private, no-store`, whatever caching it asked for
    (`finalizeResponse` → `withoutSharedCookies`). Dynamic
    responses default to `Cache-Control: no-store`.
    Test: `server/src/request-pipeline-audit.test.ts`.
39. [x] **CORS credentials pairing.** `generateCorsHeaders` never pairs
    `*` with credentials: the wildcard answers `*` without
    `Allow-Credentials` (reflecting every origin with credentials let any
    site read authenticated responses), and only origins listed by name get
    credentials. Corpus tests in `pipeline-security.test.ts` cover the
    wildcard+creds pairing, disallowed origins, and preflight rejection.
40. [x] **HTTP method/verb surface.** TRACE/TRACK/CONNECT are 405'd
    before any routing in `handler.ts` (the single funnel for node/edge
    adapters); action endpoint additionally locks non-POST to 405 and
    answers OPTIONS as a POST preflight (B-18). Test in
    `pipeline-security.test.ts`.

## E. API surface

41. [x] **GraphQL depth/complexity limits.** Already implemented —
    `analyzeQuery` enforces maxDepth (10), cost-based maxComplexity (1000),
    introspection blocking, and persisted-query allowlisting. Adversarial
    corpus added in `api-security.test.ts`.
42. [x] **Upload content sniffing.** Already implemented — `handleUpload`
    verifies magic bytes vs declared MIME (JPEG/PNG/GIF/PDF), requires the
    `WEBP` fourcc inside RIFF, requires `<svg` markup for SVG, and rejects
    NULs for text. Corpus test: `.exe`-as-`.png` and WAVE-as-WebP rejected.
    Test: `api/src/api-security.test.ts`.
43. [x] **Queue job payload validation.** `JobQueue.add` now bounds payloads
    to 256 KiB serialized / depth 10, rejects `__proto__`/`constructor`/
    `prototype` keys recursively, and rejects unserializable (BigInt/
    circular) data — same contract as action args. `api/src/queue.ts`
    (also converted the file's stray CP1252 byte to UTF-8).
    Test: `api/src/api-security.test.ts`.
44. [x] **Cron expression validation.** `MIN_JOB_INTERVAL_MS` (1 s) floor
    enforced on `every-N-*` schedules; standard 5-field cron already can't
    express sub-minute firing. `api/src/cron.ts`.
    Test: `api/src/api-security.test.ts`.
45. [x] **Connection-pool credential hygiene.** Audit: the pool never sees
    connection strings — credentials live in the caller-owned
    `ConnectionFactory`, and pool-generated errors (`acquire timeout`,
    `draining`) carry no config. Test asserts stats/errors contain no
    credential material.
    Test: `api/src/api-security.test.ts`.
46. [x] **API versioning deprecation gate.** `apiVersion` warns once per
    deprecated version in use (with sunset date) and `blockDeprecated: true`
    force-rejects them with `{ blocked: true }` — the pre-removal
    enforcement step. `api/src/versioning.ts`.
    Test: `api/src/api-security.test.ts`.
47. [x] **OpenAPI spec disclosure.** Routes marked `internal: true` and all
    `/__pledge__/*` framework endpoints are omitted from the generated spec
    when `NODE_ENV=production`, unless `includeInternal` is set.
    `api/src/openapi.ts`.
    Test: `api/src/api-security.test.ts`.
48. [x] **`api/middleware` ordering guarantee.** `composeOrderedMiddleware`
    takes `{ fn, phase }` entries (auth → parse → guard → custom → handler)
    and throws at composition time on out-of-order chains or duplicate
    handlers — an auth step can never silently run after a body reader.
    `api/src/middleware.ts`.
    Test: `api/src/api-security.test.ts`.
49. [x] **NoSQL/SQL sanitizer corpus.** Adversarial corpus in
    `api-security.test.ts`: nested `$where`, `$regex` inside filter values,
    operators nested in arrays, classic sqli patterns (`OR 1=1`, `;DROP`,
    `UNION SELECT`, `'--`), plus quote-escaping semantics.
50. [x] **`api/response-typing` leak check.** `errorResponse` now strips
    stack/code-frame/path detail keys when `NODE_ENV=production` (dev keeps
    them) — same prod-gating as handler.ts's error generalization.
    `api/src/response-typing.ts`.
    Test: `api/src/api-security.test.ts`.

## F. Client runtime & browser surface

51. [x] **Dehydrated-state parse caps.** `hydrateCache` bounds the payload
    at 4 MiB before `JSON.parse`, rejects non-object roots, skips
    `__proto__`/`constructor`/`prototype` keys and non-object entries.
    `client/src/advanced-hooks.ts`, test in `dehydrated-caps.test.ts`.
52. [x] **Router DOM sinks.** `fetchPage` → `extractRootContent` →
    `sanitizeNavigationMarkup` scrubs every SPA swap: DOMParser-flagged
    inert parse, then removes `script`/`iframe`/`object`/`embed`/`base`/
    `meta`/`link`/`template` (template's DocumentFragment escapes the
    scrub walk — found by the corpus test), `on*`/`srcdoc` attrs, and
    `javascript:`/`vbscript:`/non-media `data:` URLs (`data:` media only in
    `src`/`srcset`). jsdom corpus test in `client-security.test.ts`.
53. [x] **Client action fetch hardening.** `credentials: 'same-origin'` is
    explicit on the action RPC fetch in `server/src/actions.ts` +
    `server-fn.ts`; endpoint is a fixed relative path (inherently
    same-origin) and the token rides the HttpOnly `pledge_at` cookie
    (`__Host-pledge_at` when Secure, goal 23) — never the querystring.
    Test: `server/src/request-pipeline-audit.test.ts`.
54. [x] **`web-vitals`/telemetry client scrub.** `WebVitalsMonitor`'s
    reported route passes through `scrubbedRoute()` — only the path
    component survives whatever `getRoute` returns; query/hash (tokens,
    referrer params) can't reach the beacon.
    Test: `client/src/client-security.test.ts`.
55. [x] **Form helper CSRF parity — audit.** Action invocations always go
    through the same POST endpoint with the `pledge_at` HttpOnly cookie +
    `Origin`/`Referer` fetch-metadata checks (B-12); there is no raw
    HTML-form submission path for actions, so parity holds by construction.
    Since ROADMAP goal 63 actions also accept no-JS form posts; those pass
    the same origin check and also need the double-submit token (`_csrf`
    field equal to the `__Host-pledge_csrf` / `__pledge_csrf` cookie, goal 23),
    required even when the request carries no cookies.
    Tests: `server/src/action-security.test.ts`, `server/src/forms-without-js.test.ts`.
56. [x] **Client router URL validation.** `classifyNavigation` allows only
    `http:`/`https:` — `javascript:`/`data:`/`file:`/`vbscript:` and
    scheme-relative oddities are rejected at the boundary. Corpus tests
    in `client-security.test.ts`.
57. [x] **Service worker — documented.** PledgeJS emits no service
    worker today (`offline-hooks.ts` provides opt-in messaging hooks for
    apps that register their own). No SW surface to contain.
    Test: `client/src/client-audit.test.ts`.
58. [x] **Error boundary production leaks.** `initErrorOverlay` is a hard
    no-op when `NODE_ENV === 'production'` — the check precedes the
    `window` guard so the overlay can't initialize even with a faked DOM.
    Source overlays only ever show dev errors.
    Test: `client/src/client-security.test.ts`.
59. [x] **`postMessage` discipline — audit.** Cross-context messaging is
    `BroadcastChannel` (inherently same-origin) and same-context
    `ServiceWorker#postMessage` — neither carries a `targetOrigin` to pin.
    No `window.postMessage`/`message` listeners exist in shipped client code.
    Test: `client/src/client-audit.test.ts`.
60. [x] **Browser storage hygiene — audit.** Session/action tokens live in
    HttpOnly cookies; nothing in `client/`/`auth/` writes
    `localStorage`/`sessionStorage` — tokens are XSS-unreachable by
    construction. App-level opt-in storage remains the app's choice.
    Test: `client/src/client-audit.test.ts`.

## G. Build, CLI & scaffolding

61. [x] **`create-pledge-app` name traversal.** `validateProjectName` runs
    before `resolve(cwd, name)` in `scaffold()` and on the interactive
    prompt — rejects separators, `..`, absolute paths, drive letters,
    trailing dots/spaces and Windows device names (⇄ PP-67 rule mirrored).
    Test: `create-pledge-app/src/index.test.ts`.
62. [x] **Shell-spawn elimination.** No `shell: true`/`execSync`/`exec()`
    left in cli + create-pledge-app. `pmInvocation()` resolves the binary
    (`npm.cmd` etc. on Windows — `spawn('npm')` can't exec .cmd shims);
    `init.ts`/`upgrade.ts` spawn/execFile fixed argv, `playground.ts` uses
    `execFile` (cmd /c start only to reach the builtin), `doctor.ts` +
    `create-pledge-app` probes converted.
    Test: `cli/src/commands/cli-security.test.ts`.
63. [x] **Template integrity.** `scripts/gen-integrity.mjs` runs in the
    package build and emits `templates/.integrity.json` (sha256 per shipped
    file); `verifyTemplateIntegrity()` fails closed on hash mismatches or
    unmanifested files before `cpSync`, warns-and-proceeds only when the
    manifest is absent (unbuilt dev checkout).
    Test: `create-pledge-app/src/index.test.ts`.
64. [x] **`PLEDGEPACK_BINARY` trust.** `resolveBinary` warns that
    the override bypasses npm verification; `PLEDGEPACK_BINARY_SHA256`
    pins the binary — mismatch is a hard error, so the escape hatch can't
    silently swap binaries.
    Test: `bundler-pledgepack/src/binary-resolver.test.ts`.
65. [x] **`pledge deploy` secret hygiene.** Adapters spawn the provider
    CLIs with `deployEnv()` — base OS plumbing (PATH/HOME/TMP…) plus the
    target's own `CLOUDFLARE_*`/`VERCEL_*`/`NETLIFY_*` prefixes — instead of
    inheriting all of `process.env`. DB strings, session secrets, and other
    app env can no longer leak into provider logs/process tables.
    Test: `deploy/src/index.test.ts`.
66. [x] **`pledge upgrade` verification.** `warnIfUnprovenanced` queries the
    packument for `dist.attestations` and warns when the target release
    isn't sigstore-provenanced; `dist.integrity` still pins tarball bytes
    through the package manager's own verification.
    Test: `cli/src/commands/cli-security.test.ts`.
67. [x] **SBOM signing.** `writeSBOM` output now ships a `.sha256` sidecar
    (`<digest>  <filename>`) so deploy pipelines can pin the artifact.
    Full sigstore signing + strict-path verify-on-deploy remains the ⇄
    PP-84 contract work.
    2026-12-11: the SBOM is deterministic and signed with Ed25519 when
    `PLEDGE_SBOM_SIGN_KEY` is set (`bom.cdx.json.sig` + `.pub`, ROADMAP goal 55).
    Test: `server/src/sbom-signing.test.ts`.
68. [x] **Doctor security checks.** `checkSecurityPosture` adds a Security
    category to `pledge doctor` (⇄ PP-91): `.env` files not gitignored,
    missing/weak `PLEDGE_SECRET`, debug flags under `NODE_ENV=production`,
    and unpinned `PLEDGEPACK_BINARY` overrides.
    Test: `cli/src/commands/cli-security.test.ts`.
69. [x] **CLI output injection.** `sanitizeTerminal` strips ANSI/C0/C1
    controls from untrusted strings before echo in `create-pledge-app`
    (project name, target dir — the only surfaces where adversarial
    user-supplied names reach the terminal). Doctor/upgrade echo only
    filesystem-derived paths of the app's own tree, which an attacker
    with write access to could already control — no untrusted surface.
    Test: `create-pledge-app/src/index.test.ts`.
70. [x] **`pledge dev` bind posture.** Non-loopback `--host` values print a
    loud warning that HMR/source maps/transform endpoints become
    LAN-reachable. The framework dev proxy already token-gates via the
    `PLEDGEPACK_DEV_TOKEN` contract (PJ-71).
    Test: `cli/src/commands/cli-security.test.ts`.

## H. PledgePack ⇄ PledgeJS contract (sync-critical)

*Both repos must stay consistent on these — a mismatch is a silent hole.*

71. [x] **Dev-proxy token propagation.** Contract: `PLEDGEPACK_DEV_TOKEN`
    env var — `bundler-pledgepack` generates 128-bit per-session, sets it in
    the child env; pledgepack `apply_dev_token_env` consumes-and-removes it
    (envPrefix can't leak it) and gates the dev server on `X-Pledge-Token`.
    The node proxy attaches the header on HTTP + WS upgrade and strips
    client `?token=`/`pledge_token`/`x-pledge-token` spoofs; browser never
    sees it. Tests: `dev-proxy.test.ts` + `dev_token_env_contract` (Rust).
72. [x] **Manifest schema versioning.** `pledge start` now calls
    `validateManifestFile(path, { strict: true })` — a `schema_version`
    newer than the adapter understands is a hard error (incompatible route
    table = can't trust resolution); runtime `loadManifest` keeps the
    warn-and-proceed contract for additive drift. Tests: `manifest.test.ts`.
73. [x] **Manifest integrity.** `bundler-pledgepack/src/manifest.ts`:
    `pledge start` fails closed on malformed manifests; `file` entries must
    be safe relative paths (tampered-manifest traversal → `resolveContained`
    blocks escape at the join site); schema_version checked (warn on
    newer/older). Signature verification consumes PP-10 when pledgepack
    emits `signature` — until then the field warns as unverifiable.
    Tests: `manifest.test.ts`.
74. [x] **Env-prefix contract.** `PLEDGEPACK_DEV_TOKEN` is structurally
    outside the browser `PLEDGE_` prefix (can't be inlined into client
    bundles), PledgePack's `INTERNAL_ENV_DENYLIST` overrides any
    over-broad configured prefix, and `env-contract.test.ts` pins the name
    + every consumer site — including the sibling Rust source when the
    pledgepack checkout is present.
75. [x] **Adapter hydration-serialization parity** (⇄ PP-71, PP-76).
    Both sides escape `<` → `\u003c` for script-embedded data: TS
    `escapeJsonForScript`/`scriptSafeStringLiteral` in shared vs Rust
    `js_str` in `crates/core/src/bundle.rs`. The parity test asserts the
    convention on both sources (sibling-conditional on the Rust side).
    Test: `bundler-pledgepack/src/env-contract.test.ts`.
76. [x] **`security: "strict"` passthrough.** `securityPresetEnv()` maps
    `security: 'strict'` to `PLEDGE_SECURITY_PRESET=strict` in the
    pledgepack child env at every spawn site (build + dev); pledgepack
    maps it to `security.preset = strict` (⇄ PP-98). Contract pinned by
    `env-contract.test.ts`.
77. [x] **Cross-repo contract CI.** `.github/workflows/contract.yml` checks
    out the sibling pledgepack repo and runs `scripts/check-contract.mjs`
    (constant parity, no Rust toolchain needed) plus the contract test
    files on both sides — manifest signature, dev-token env, dev proxy —
    and `cargo test` on the Rust contract tests. Runs on push/PR, daily
    cron, and on demand against a chosen pledgepack ref.
    Test: `shared/src/repo-invariants.test.ts`.
78. [x] **CSP/SRI alignment — audit.** Disjoint ownership: pledgepack's
    `inject_sri_into_html`/`inject_csp_meta` are build-time transforms over
    bundler-emitted static HTML; `applyScriptSecurity` + the CSP header run
    at SSR runtime over pledgejs-emitted HTML — the two never process the
    same document. Both are idempotent (skip existing `integrity`/`nonce`),
    so a document that somehow passed through both composes without
    double-injection.
    Test: `shared/src/render-security.test.ts`.
79. [x] **`.psx` validation parity.** Moot: `.psx` was removed on both
    sides, so there is no shared codegen contract left to keep in step.
    2026-12-12: pledgejs dropped PSX in 0.3 (ROADMAP goals 24–27);
    pledgepack no longer discovers `.psx` route files (`core/src/router.rs`,
    test `psx_files_are_not_routes`) or the `server/*.rs` Rust backend
    (`adapter-pledgestack`). Native handlers return as `route.rs` /
    `route.zig` (CONTRACT-V3 §9); their method/param contract gets its own
    item when that design is accepted.
    Test: `repo-invariants.test.ts` (the PSX paths stay deleted).
80. [x] **Native binary trust chain.** `MIN_PLEDGEPACK_VERSION` (`'0.5.0'`
    since ROADMAP goal 19; it was `'0.4.2'`) in `binary-resolver.ts` — the npm-resolved package's version is read
    from its package.json and versions below the floor refuse to execute
    (tagged error propagates past the candidate-fallback catch).
    `PLEDGEPACK_BINARY` overrides carry their own trust path (warn +
    optional `PLEDGEPACK_BINARY_SHA256` pin — goal 64).
    Test: `bundler-pledgepack/src/binary-resolver.test.ts`.

## I. Edge, adapters & WebSocket

81. [x] **Edge internal-header trust — audit.** `cf-connecting-ip`,
    `cf-ipcountry`, `x-vercel-ip-country` are read only inside the edge
    adapters' Request handlers (cloudflare/vercel runtime), where the
    platform owns them. On Node only `geoRestriction` reads the country
    headers, and only from an address in `trustedProxies`: a visitor who
    connects directly and forges `cf-*` names no country.
    Tests: `server/src/request-pipeline-audit.test.ts`,
    `server/src/country-gate.test.ts`.
82. [x] **WS message caps.** `createAuthenticatedWSRoute` enforces both:
    per-connection token-bucket rate limit (default 10 msg/s, burst 20,
    closes 4002) and a per-message byte cap (default 1 MiB over UTF-8
    length, closes 4003) in `ws/src/auth.ts`. Tests: `ws-upgrade.test.ts`.
83. [x] **WS origin checking.** `checkOrigin` in `ws-upgrade.ts` rejects
    upgrades whose `Origin` host differs from `Host` unless allowlisted via
    `config.cors.origins` (or `*`) — 403 + socket destroy; malformed Origin
    is rejected; Origin-less (non-browser) clients pass. Corpus in
    `ws-upgrade.test.ts` (cross-origin 403, allowlisted pass).
84. [x] **Adapter env propagation — audit.** Zero `process.env` references
    in `packages/adapters/src` response paths — adapters translate
    platform events into Request/Response without copying server env into
    headers or bodies. Deploy-side env is separately filtered (goal 65).
    Test: `adapters/src/adapter-env-audit.test.ts`.
85. [x] **Edge JWT parity.** `edge-security.ts` verifies with a configurable
    `algorithms` allowlist defaulting `['RS256','ES256']` — the algorithm
    is validated BEFORE signature verification, the same fail-closed
    contract as node-side goal 28 (`allowedAlgorithms`). `alg:none` and
    HS-confusion are impossible in the allowlist.
    Test: `adapters/src/edge-security.test.ts`.
86. [x] **Multi-instance rate limiting — documented.** The token-bucket
    limiters (`ws/src/auth.ts`, `server/src/safety-net.ts`) are per-instance in-memory —
    each edge POP/region enforces its own count, so effective global
    throughput is `limit × POPs`. For real global limiting the lockout
    counter is store-pluggable via `setBruteForceStore` /
    `session.store` (goal 29) — wire a Redis/KV-backed store for
    multi-instance enforcement. Since ROADMAP goal 77 the request and
    action limiter also takes a shared `rateLimit.store`
    (`redisRateLimitStore`), and `pledge start` refuses the per-process store
    in production unless `rateLimit.allowPerProcessStore: true` declares a
    single instance (`server/src/rate-limit-store.test.ts`).
    Test: `server/src/safety-net.test.ts` (shared-store lockout plumbing).
87. [x] **Lambda cold-start secret handling — audit.** `adapters/src/lambda.ts`
    reads no env and stores no secrets — decryption/secrets-manager
    integration is the operator's side (Lambda env, SSM, Secrets Manager);
    nothing in the adapter writes secrets into layer config, stage config,
    or responses where they'd surface cross-account.
    Test: `adapters/src/adapter-env-audit.test.ts`.
88. [x] **Netlify/Vercel deploy contexts.** After goal 65, deploy children
    receive only `VERCEL_*`/`NETLIFY_*` env — arbitrary prod secrets
    (DATABASE_URL etc.) never reach the provider CLI or get baked into
    deployments. Preview-vs-production secret scoping itself is enforced
    provider-side (Vercel env targets / Netlify deploy contexts) — the
    adapter's guarantee is that non-provider env can't leak in.
    Test: `deploy/src/index.test.ts`.
89. [x] **Fetch-cache poisoning audit.** `serverCachedFetch` now: refuses
    to cache credential-bearing requests under the default mode (explicit
    `force-cache`/`isr` opt-in still keys per-credential), never caches
    non-OK/`Set-Cookie`/`private|no-store` responses (incl. background
    revalidation). `cachedFetchWithCookies` folds auth/cookie headers into
    the variant key. Tests: `server/src/fetch-cache-auth.test.ts`.
90. [x] **CDN purge auth.** Provider API hosts are compile-time constants —
    `options.endpoint` is refused outright (a configurable endpoint would
    exfiltrate the token to an attacker host). `zoneId`/`serviceId` must
    match the provider ID charset (no path/query injection into API URLs),
    the token must be non-empty before any request, and purge targets
    reject control characters. Tests: `cdn-purge.test.ts`.

## J. Supply chain, tests & docs

91. [x] **Orphaned-module supply-chain review.** `psx/index.ts` excludes
    `edge-durable-objects`, `lambda-psx`, `multi-region` and
    `monitoring-dashboard` from the public barrel with an explicit note —
    unconsumed by any request path or CLI command, reachable only via
    direct relative imports in tests. Not production-audited by exclusion.
    2026-12-11: the PSX tree and these orphaned modules were deleted outright
    (ROADMAP goals 24–27). Test: `shared/src/repo-invariants.test.ts`.
92. [x] **JS-fallback parity audit.** `integrations-fallback.ts` terminal
    PBKDF2 now meets the primary contract: 600k iterations (OWASP floor
    for HMAC-SHA256, up from 100k), iteration count stored in the hash
    (`pbkdf2$<iters>$<salt>$<hash>` — legacy 3-field hashes still verify),
    `timingSafeEqual` instead of `===`, and a warn-once so the argon2 →
    PBKDF2 downgrade is never silent.
    2026-12-11: `integrations-fallback.ts` was deleted with PSX; no PBKDF2
    downgrade path remains. Test: `shared/src/repo-invariants.test.ts`.
93. [x] **pnpm `allowBuilds` audit.** `pnpm-workspace.yaml` allowBuilds is
    the minimal set — `argon2`, `esbuild`, `pledgepack` (native builds) +
    `puppeteer` (browser download). Every other postinstall is gated off.
    Test: `shared/src/repo-invariants.test.ts`.
94. [x] **Publish provenance.** `release.yml` publishes with
    `PNPM_CONFIG_PROVENANCE: "true"` on the changesets publish step, so each
    package gets a sigstore provenance attestation (⇄ PP-81/82). The first
    releases (pledgestack 0.3.0, create-pledge-app 0.2.0) have none: pnpm 11
    ignores `NPM_CONFIG_PROVENANCE`, which was set then. Later releases carry one (checked on npm for
    pledgestack 0.6.0 and create-pledge-app 0.4.0).
    Test: `shared/src/repo-invariants.test.ts`.
95. [x] **Coverage floors.** `scripts/check-coverage-floors.mjs` rolls
    `coverage-summary.json` up per package and enforces aggregate floors
    (statements/branches/functions/lines; 2026-12-15) for `server/`
    (82/75/87/84), `auth/` (84/77/86/86), `api/` (72/65/64/75), `client/`
    (89/79/86/92), `kit/` (90/83/92/94) and `secret/` (99/89/99/99) — vitest's glob thresholds are per-file, not per-package,
    hence the dedicated check; wired into `ci.yml` after `vitest --coverage`.
    Ratchet-style: set just below measured, raise only.
    Test: `shared/src/repo-invariants.test.ts`.
96. [x] **Security e2e suite.** `security-e2e.test.ts` drives the real
    `createRequestHandler` through all four named classes: forged
    `x-pledge-*`/`x-middleware-*` headers (stripped; can't smuggle trust),
    cross-origin POST (403 from another site; same-origin passes, and so does
    a client that is not a browser and sends no cookies), action POST without `pledge_at` (401/403 before dispatch), and
    XFF spoofing (ignored from untrusted peers, honored only via
    configured `trustedProxies`).
97. [x] **Dependency hygiene CI.** `minimumReleaseAge: 1440` + the
    `pledgepack@0.6.1` exclusion hold in `pnpm-workspace.yaml`;
    `pnpm audit --audit-level=high` runs as its own job in
    `.github/workflows/audit.yml` on every push/PR (plus weekly) —
    branch-protection "required" is a repo setting, but the check exists
    and fails the run.
    Test: `shared/src/repo-invariants.test.ts`.
98. [x] **Named regression test per goal.** Same rule as pledgepack: each
    goal lands with an adversarial test named in this file.
    2026-12-11: enforced by `scripts/check-security-tests.mjs` in CI.
    Test: `shared/src/repo-invariants.test.ts`.
99. [x] **Security docs sync.** `docs/security.md`, `SECURITY.md`,
    `AUDIT-STATUS.md` and this file cross-reference each other; AUDIT-STATUS
    gets a "SECURITY-100 progress" line per release.
    2026-12-11: AUDIT-STATUS now points to the generated status page;
    SECURITY.md and the exploit table are kept in sync by
    `scripts/check-exploit-table.mjs` (ROADMAP goals 33, 98).
    Test: `shared/src/exploit-table.test.ts`.
100. [~] **External review.** Independent security review of `auth/` +
    `server/handler.ts` + RSC serialization before the 1.0 security claims
    (⇄ PP-100 — ideally one engagement covering both repos).
    2026-12-11: scope written in `docs/security-review-scope.md`; remaining:
    engaging an independent reviewer and publishing findings.

---

## Sync contract with pledgepack

The two files share the boundary this way:

| Concern | Owner | Goal |
|---|---|---|
| Bundler codegen/SRI/CSP emission | pledgepack | PP-A, PP-G |
| Framework render/serialization escaping | pledgejs (here) | A, F |
| Hydration serialization | **shared** — one rule, two implementations | 75 ⇄ PP-71/76 |
| Dev-server socket/origin/token | pledgepack | PP-C |
| Framework dev proxy → bundler | **shared** — `PLEDGEPACK_DEV_TOKEN` env → `X-Pledge-Token` header | 71 |
| Env public/private contract | **shared** | 74 |
| `.psx` handling | removed on both sides | 79 (closed) |
| Signed manifest produce→consume | pledgepack emits, pledgejs verifies | 73 ⇄ PP-10 |
| Plugin/signature trust | pledgepack | PP-D, PP-E |
| Supply-chain attestation | mirrored | 94 ⇄ PP-81–84 |

Rule: any change to one side of a `⇄` row needs a matching test in the other
repo — the cross-repo contract CI (goal 77) is what keeps them honest.
