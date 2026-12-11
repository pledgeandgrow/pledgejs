# PledgeStack: 100 Goals

> Created 2026-12-11. Replaces `docs/roadmap.md`, `docs/roadmap-issues.md` and
> `docs/seo-geo-roadmap.md`. Direction: [VISION.md](VISION.md). Security goal
> register (goal IDs cited in code): [docs/SECURITY-100.md](docs/SECURITY-100.md).
>
> Rule: a goal is `[x]` only when it is verified by a command or a named test
> that runs in CI. Legend: `[ ]` open · `[~]` partial · `[x]` done.

## Current state (verified 2026-12-11)

Measured on the working tree, which holds 89 uncommitted tracked files
(+3019/−337) on top of `b79ea85`.

**Working**

| Check | Result |
|---|---|
| `pnpm install --frozen-lockfile` | passes; pledgepack 0.4.2 binary downloaded and checksum-verified |
| `pnpm build:packages` | passes (77s) |
| `pnpm typecheck` | 0 errors |
| `pnpm lint` | 0 errors, 76 warnings |
| `pnpm test` | 1892 passed, 6 skipped, 0 failed (218 files) |
| `scripts/check-release.mjs --dist` | passes |
| `scripts/e2e-smoke.mjs` | passes: scaffold → install → build with real pledgepack → `pledge start` and `pledge dev` return 200 |
| pledgepack integration | real: schema-version handshake and manifest path-containment checks |

**Not working**

| Problem | Evidence |
|---|---|
| `pnpm test:coverage` exits 1 | `client-security.test.ts` "F-52 … strips scriptable residue" times out at 15s under coverage; passes alone in 5.5s |
| `scripts/check-security-tests.mjs` exits 1 | 56 goals marked `[x]` in SECURITY-100 name no existing test; the script is not run in CI |
| New apps log `Can't resolve 'tailwindcss'` | CLI generates `tailwind.config.ts`; the scaffold does not install Tailwind |
| "Rust-accelerated" features run on JS | none of the 17 crates in `packages/core/native/` ship |
| PSX integrations are stubs | 15 wrappers in `packages/core/src/psx/integrations.ts` |
| Orphaned modules | 12 PSX modules exported and tested but wired to nothing |
| Thin non-React renderers | Vue, Solid, Svelte: ~300 LOC and one test file each |
| Untested editor extensions | `vscode-extension`, `vscode-psx`: 0 tests |
| Docs drift | README says 1644 tests, AUDIT-STATUS 1660, actual 1898; AUDIT-STATUS contradicts itself on rc mode |
| No cross-repo CI with pledgepack | HMR and manifest contract untested across repos |

---

## A. Fix what is broken now (1–20)

1. [ ] **Land the uncommitted work.** Split the 89-file diff into reviewed commits. *Done when:* `git status` is clean and every result above reproduces from HEAD.
2. [ ] **Fix the coverage-run timeout.** Preload `jsdom` or raise the timeout for F-52 in `packages/client/src/client-security.test.ts`. *Done when:* `pnpm test:coverage` exits 0 three runs in a row.
3. [ ] **Measure and publish real coverage.** Record line/branch coverage per package from a green coverage run. *Done when:* numbers are generated into `AUDIT-STATUS.md`, not typed.
4. [ ] **Run the security-test checker in CI.** Add `scripts/check-security-tests.mjs` to `ci.yml`. *Done when:* CI fails if a `[x]` goal names no existing test.
5. [ ] **Named tests: server actions (SECURITY-100 goals 11–19).** *Done when:* each goal names an existing `*.test.ts`.
6. [ ] **Named tests: middleware and request (goals 30, 33–38).** *Done when:* each goal names an existing test.
7. [ ] **Named tests: API surface (goals 42–50).** *Done when:* each goal names an existing test.
8. [ ] **Named tests: client runtime (goals 53–60).** Audit-only goals get a test that pins the audited invariant. *Done when:* each goal names an existing test.
9. [ ] **Named tests: CLI and scaffolder (goals 61–70).** *Done when:* each goal names an existing test.
10. [ ] **Named tests: adapters, edge and supply chain (goals 75–97).** *Done when:* `check-security-tests.mjs` exits 0.
11. [ ] **Fix the scaffold Tailwind error.** Stop auto-generating `tailwind.config.ts` unless Tailwind is a dependency. *Done when:* e2e smoke build log has no resolve errors, and the smoke test fails on any `Error:` line.
12. [ ] **Zero lint warnings.** Fix the 76 warnings, then make warnings fail CI. *Done when:* `pnpm lint --max-warnings 0` passes.
13. [ ] **Generated counts.** README, AUDIT-STATUS and docs read test/package counts from a generated file. *Done when:* no hand-typed count remains.
14. [ ] **Fix AUDIT-STATUS contradictions.** One release mode, one date, one source of truth. *Done when:* the file states no figure that a command contradicts.
15. [ ] **Archive SESSION-LOG.md.** Move it to `docs/archive/` with its stale figures marked historical.
16. [ ] **Rewrite README for the vision.** Positioning: "the secure framework for apps with a login". Remove agnostic and Rust-acceleration claims. *Done when:* every README claim links to a test or doc.
17. [ ] **Repoint roadmap references in code.** Comments citing "Items N of the PledgeStack roadmap" (`edge-security.ts`, `observability.ts`, `safety-net.ts`, `supply-chain.ts`, `selective-hydration.ts`, `error-boundary-telemetry.ts`) cite this file or SECURITY-100 instead.
18. [ ] **Run e2e smoke in CI.** `scripts/e2e-smoke.mjs` runs on every PR on Linux and Windows.
19. [ ] **Pin the pledgepack version deliberately.** Bump to the release that fixes pledgepack's HTML-injection bug; record the minimum in `binary-resolver.ts`.
20. [ ] **Consolidate status docs.** `AUDIT-STATUS.md`, `docs/limitations.md`, `docs/production-readiness-log.md` and `docs/capabilities.md` merge into one generated status page plus this roadmap.

## B. Shrink to the vision (21–32)

21. [ ] **Remove `renderer-vue`.** React is the only UI runtime. Changeset with migration note.
22. [ ] **Remove `renderer-solid`.**
23. [ ] **Remove `renderer-svelte`.**
24. [ ] **Remove PSX integration stubs.** The 15 wrappers in `psx/integrations.ts` and their fallbacks.
25. [ ] **Remove the 12 orphaned PSX modules** (multi-region, canary, rollback, worker-pool, jit-templates and the rest) or move them to an `experimental/` branch.
26. [ ] **Remove or quarantine `packages/core/native/`.** No unshipped native crate in the main tree; no "Rust-accelerated" claim anywhere.
27. [ ] **Remove `vscode-psx`** together with PSX; keep `vscode-extension` only if it gains tests (goal 92).
28. [ ] **Decide the content packages.** Keep `seo` and `sitemap` (shops need them); move `rss`, `mdx` and `content` out of the core release group.
29. [ ] **Decide `bundler-vite`.** Either a dev-only fallback with a documented end date, or removed.
30. [ ] **Prune the CLI.** Reduce ~30 commands to the core set (`init`, `dev`, `build`, `start`, `add`, `audit`, `qualify`, `verify`, `doctor`, `upgrade`, `deploy`). *Done when:* `pledge --help` lists only supported commands.
31. [ ] **Prune deploy adapters to self-hosting first.** Node and Docker are first-class; other targets are optional and labelled.
32. [ ] **Measure the shrink.** Record total source LOC and public exports before and after section B in the generated status page.

## C. Secure core (33–55)

33. [ ] **Exploit-class table.** `docs/security.md` lists each class → mechanism → test that must fail → status, as in VISION.md. *Done when:* CI checks each "covered" row's test exists.
34. [ ] **`SafeHtml` typed sink.** Rendering and `Response` builders accept only `SafeHtml` for HTML. *Done when:* a raw string reaching an HTML sink is a type error, with a failing-compile test.
35. [ ] **`SafeUrl` for redirects and links.** `redirect()`, `Location` headers and `href` helpers take only `SafeUrl`. Extends `open-redirect.ts`.
36. [ ] **`sql` tagged template.** DB adapters accept only `sql\`...\`` queries; string concatenation is a type error.
37. [ ] **`SafePath` for file access.** Static serving, uploads and storage helpers take only contained paths.
38. [ ] **Trusted Types by default.** Default CSP includes `require-trusted-types-for 'script'` with a framework policy. *Done when:* a browser test shows a raw `innerHTML` assignment is blocked.
39. [ ] **Finish the `innerHTML` sink audit (SECURITY-100 #2).** Every remaining sink goes through `SafeHtml` or is removed.
40. [ ] **`Untrusted<T>` request inputs.** Params, search params, body, headers and cookies are untrusted until a schema validates them.
41. [ ] **`Secret<T>`.** Throws on `toString`/`JSON.stringify`, redacted in logs and error overlays.
42. [ ] **Client-bundle secret detection.** The build fails if a `Secret` or server-only module is reachable from a client bundle (with pledgepack's module graph). Completes SECURITY-100 #16.
43. [ ] **Server/client boundary check.** A client component reaching a server-only effect is a build error, with a fixture test.
44. [ ] **Capability manifests.** Routes and modules declare `db`, `net`, `fs`, `env` capabilities.
45. [ ] **Build-time capability enforcement.** pledgepack fails the build when an ungranted module reaches `node:fs`, `child_process`, `net` or `fetch`. npm dependencies get no capabilities by default.
46. [ ] **Runtime egress allowlist.** Outbound `fetch` from server code is limited to declared hosts.
47. [ ] **Privilege drop in `pledge start`.** Node `--permission` with declared filesystem paths only.
48. [ ] **Linux sandbox profile.** Optional Landlock/seccomp profile for `pledge start` (Fid's `os_sandbox` model).
49. [ ] **`pledge audit`.** Lists every `dangerouslySetInnerHTML`, raw SQL, relaxed CSP, granted capability and other escape hatch; lint fails on any without a `// SAFETY:` justification.
50. [ ] **`pledge qualify`.** Emits JSON evidence: each security rule, its test, and whether it passes.
51. [ ] **No silent security opt-outs.** Disabling a protection requires an explicit `unsafe` config key and logs a warning at startup.
52. [ ] **Revocable sessions by default.** Server-side session revocation on by default for the new positioning; stateless HMAC is opt-in.
53. [ ] **`__Host-` cookie prefix everywhere (SECURITY-100 #23).**
54. [ ] **SAML XML-DSig library (SECURITY-100 #22).** Replace the C14N subset with a maintained implementation, or drop SAML until it is done.
55. [ ] **Signed SBOM (SECURITY-100 #67).** Signature, not only a `.sha256` sidecar.

## D. Privacy and anonymity defaults (56–63)

56. [ ] **No third-party requests by default.** Default CSP `default-src 'self'`; a build warning for any external origin.
57. [ ] **Identifying headers off.** `Referrer-Policy: no-referrer`; no `X-Powered-By` or version headers. *Done when:* a test asserts the default header set.
58. [ ] **Minimal logging.** IP addresses truncated or omitted by default; request IDs instead of user identifiers.
59. [ ] **No analytics by default.** Telemetry and web-vitals reporting are off until configured with consent.
60. [ ] **PII marking.** Mark fields as personal data; they cannot be logged, serialised to analytics or sent to third parties without a consent check (`packages/privacy`).
61. [ ] **GDPR operations wired.** Data export and deletion run end to end against the DB layer.
62. [ ] **Tor-friendly.** `Onion-Location` support and a test that a built app works with no external origin reachable.
63. [ ] **Forms work without JavaScript.** Server actions and forms degrade to plain POST with CSRF protection.

## E. App toolkit: the annoying details (64–80)

64. [ ] **One schema to rule them.** A schema defines DB row, form, validation, API type and URL params.
65. [ ] **Permissions.** `can('orders.refund')`, enforced on the server in `load` and `action`; the UI hides what the user cannot do.
66. [ ] **Auth presets.** `auth: { providers, mfa: true }` with passkeys, MFA and password reset as config, not code.
67. [ ] **Form component.** Typed fields, server validation, pending/error state, double-submit guard, CSRF built in.
68. [ ] **DataTable.** Server pagination, sort, filter and export, with state in the URL.
69. [ ] **Validated search params.** TanStack-style typed URL state for every page.
70. [ ] **Audit log.** Every server action records who changed what, automatically.
71. [ ] **Uploads.** Size limit, real content-type sniffing, storage driver, signed download URLs.
72. [ ] **Webhooks.** `webhook('stripe', handler)` with signature verification, replay protection and idempotency.
73. [ ] **`Money` type.** Decimal money with currency; floats rejected in money fields.
74. [ ] **Background jobs.** `job()` with retries, backoff and a built-in queue; durable backend optional.
75. [ ] **Email.** `email()` with templates, queueing and a dev inbox.
76. [ ] **Multi-tenancy.** Tenant scope enforced on every query; a cross-tenant read is a failing test.
77. [ ] **Rate limiting with a shared store.** Redis-backed by default in production; the per-process fallback is dev-only.
78. [ ] **Data layer.** First-class Postgres and SQLite adapters with migrations, using the `sql` template.
79. [ ] **Islands for dashboards.** Server-rendered pages with interactive islands; a measured JS budget per page.
80. [ ] **Query caching.** TanStack-Query-style cache and invalidation tied to server actions.

## F. Developer experience (81–90)

81. [ ] **`pledge add resource <name>`.** Scaffolds schema, table, form, routes and permissions.
82. [ ] **`pledge add auth` / `pledge add payments`.**
83. [ ] **Admin dashboard starter (flagship).**
84. [ ] **E-commerce starter.**
85. [ ] **Client portal starter.**
86. [ ] **Devtools security panel.** Per route: capabilities, permissions, validated inputs, shipped JS.
87. [ ] **Release channels.** `canary` weekly, `stable` monthly, `lts` for sensitive-data users; documented support windows.
88. [ ] **Codemods with every breaking change.** `pledge upgrade` applies them; each codemod has a fixture test.
89. [ ] **`pledge doctor` covers the vision.** Checks capabilities, secrets, CSP, session mode and pledgepack version.
90. [ ] **Docs site rewrite.** Guides for dashboards, portals and shops; no blog tutorials.

## G. Quality and proof (91–100)

91. [ ] **Cross-repo CI with pledgepack.** Builds both repos together and tests the manifest contract and HMR.
92. [ ] **Tests for `vscode-extension`** or remove it.
93. [ ] **Browser e2e security suite.** Playwright tests proving CSP, Trusted Types, CSRF and cookie flags in a real browser.
94. [ ] **Fuzz the parsers.** Router, cookie, multipart, header and manifest parsers fuzzed in CI.
95. [ ] **Raise coverage floors.** From the measured baseline (goal 3) towards 70% lines on `server`, `auth`, `client`.
96. [ ] **`pledge verify`.** Checks a deployed bundle matches a reproducible build from source.
97. [ ] **Publish provenance.** npm `--provenance` for every package.
98. [ ] **Security docs sync (SECURITY-100 #99).** `SECURITY.md`, `docs/security.md` and the exploit-class table agree, checked in CI.
99. [ ] **Ops hardening guide.** Deployment checklist for self-hosting: headers, TLS, secrets, backups, sandboxing.
100. [ ] **External security review (SECURITY-100 #100).** Independent review of `auth`, `server` and the secure core, with findings published.
