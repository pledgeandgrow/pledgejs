# External security review: scope (ROADMAP goal 100, SECURITY-100 #100)

Status: scope written; no reviewer engaged yet. Findings will be published in
`docs/security-review-<date>.md` with the fix commit for each.

## In scope

| Area | Code | Why |
|---|---|---|
| Sessions and auth | `packages/auth/src` (sessions, OAuth/PKCE, SAML delegation, WebAuthn, TOTP, password reset) | holds credentials and session state |
| Request pipeline | `packages/server/src/handler.ts`, `node.ts`, `edge.ts`, `security-headers.ts`, `runtime-security.ts` | CSRF, host names, action endpoint, CSP/Trusted Types, egress allowlist, permission sandbox |
| Serialization | RSC/hydration payloads (`packages/core/src/render`, `packages/client/src`) | XSS through data |
| Typed sinks | `packages/shared/src` (`SafeHtml`, `SafeUrl`, `sql`, `SafePath`, `Untrusted`) | the secure core's guarantees |
| Build contract | `packages/bundler-pledgepack/src` (build policy, diagnostics, manifests v2 and v3, signature) and pledgepack's side of CONTRACT.md | capability and secret enforcement at build time |
| Toolkit | `packages/kit/src` (webhooks, uploads, tenancy, permissions, data layer) | money, files and tenant isolation |

Ideally one engagement covers pledgepack too (its PP-100 register).

## What reviewers get

- The exploit-class table in [security.md](security.md) and the register
  [SECURITY-100.md](SECURITY-100.md), each row naming the test that must fail
  if the protection regresses.
- `pledge qualify` JSON evidence for the reviewed commit.
- A reproducible build (`pledge verify`) of the reviewed commit.

## Out of scope

`pledgestack/mdx`, `pledgestack/content` and the internal `rss` package,
the Vite dev fallback, and managed-platform deploy adapters.
