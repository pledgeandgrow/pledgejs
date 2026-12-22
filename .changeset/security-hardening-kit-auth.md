---
'pledgestack': patch
---

Security and reliability hardening across auth, kit, api, adapters, secret, sitemap and the CLI.

- `createSafeFetch` now resolves a host once and connects only to the addresses it checked (no second DNS lookup, no fallback to the system resolver). It blocks more internal addresses (IPv4 inside NAT64, 6to4 and IPv4-compatible IPv6, all of fe80::/10, multicast, broadcast, 198.18.0.0/15 and 240.0.0.0/4). It also takes `maxResponseBytes` (default 10 MiB) and `timeoutMs` (default 30 s).
- `handleUpload` checks the type found in the file's bytes, not the type the browser claims. By default it accepts only PNG, JPEG, GIF and WebP: SVG, text and CSV must be listed in `allowedTypes`. Files of other allowed types are stored without an extension, and existing files are never overwritten.
- Form actions and webhooks enforce their body size limit on chunked bodies too (413). Webhooks report handler crashes through a new `onError` option, which defaults to `console.error`.
- Field decryption accepts only full 16-byte GCM tags and 12-byte IVs. The KMS keyring retries after a failed KMS call instead of caching the failure.
- API route rate limits key only on the resolved client IP and never on `X-Forwarded-For` / `X-Real-IP`.
- The dev email inbox is served only when NODE_ENV is `development` or `test`, or with `route({ enabled: true })`. `pledge dev` now sets NODE_ENV=development when it is unset.
- Postgres transactions release, and if needed destroy, the connection when BEGIN or ROLLBACK fails, and a failed ROLLBACK no longer hides the original error.
- The audit log moves its hash chain forward only after every sink has stored the entry, and no longer changes the caller's `diff` object.
- Session indexes are updated one at a time per user, so `revokeAllForUser` catches sessions created at the same moment. The index drops dead sessions and keeps at most 100 per user, revoking the oldest.
- `JWKSManager.sign` picks the algorithm from the key type (ES256/384/512 for EC keys) and throws when the algorithm and key do not match.
- The legacy `verifyOAuthState` refuses redirects to other origins and supports a browser binding, as `OAuthManager` does. It is now marked deprecated.
- `JobQueue` retries failed jobs with exponential backoff (`retryBaseDelayMs`, `retryMaxDelayMs`) and uses random UUID job ids.
- RBAC route rules normalise paths (`/admin/`, `//admin`, `/x/../admin`), support `[param]` and trailing `*` patterns and pick the most specific rule. A new `defaultDeny` option refuses routes that no rule covers. `usePermissions().permissions` now includes role permissions alongside direct ones.
- API keys are looked up by their public id (one hash check per request). Rate-limit state is freed on revoke and cleanup, and `*` in a route scope no longer matches across `/`.
- Edge JWKS fetches are shared between concurrent requests, time out after 5 s and keep serving the cached keys when the identity provider fails.
- `redactSecrets` keeps Date, URL and RegExp values, walks Maps and Sets, and summarises binary data. `RotatingSecret` reports refresh failures through `onError`, or by default a `console.warn` at most once every 5 minutes.
- The generated payments webhook route builds its handler only after the secret check, so a missing secret returns 503 instead of crashing.
- Static builds include the sitemap plugin's `sitemap.xml` and `robots.txt`, and sitemap fields are XML-escaped.
