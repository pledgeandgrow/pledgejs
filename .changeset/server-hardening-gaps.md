---
"pledgestack-server": minor
"pledgestack": patch
---

Server hardening:

- **WebSocket upgrades go through the rate limiter and the app's middleware.** Upgrades never reach the request handler, so an auth `middleware.ts` guarding `/ws/*` did nothing and upgrades were not rate limited. The new `checkWsUpgrade` step runs both before the socket opens: a middleware redirect, rewrite or `next: false` refuses the upgrade with 403, and a client over the limit gets 429 (its own `ws:` bucket). In dev, upgrades (HMR included) also get the DNS-rebinding Host check.
- **Request URLs use `config.siteUrl` when it is set.** With `hostname: '0.0.0.0'` every request was `http://0.0.0.0:3000/…`, so the CSRF origin fallback and the same-origin redirect and rewrite checks compared against the wrong origin. The origin is now `siteUrl` when configured, else the bind address as before; it is never taken from `Host` or forwarded headers (SECURITY-100 #35). Behind a proxy or on `0.0.0.0`, set `siteUrl`. An absolute-form request target (`GET http://other-host/x`) can no longer replace the origin.
- **Malformed limits fail closed.** `PLEDGE_MAX_BODY_SIZE=1mb` parsed to `NaN`, and `size > NaN` is always false, so a typo removed the body-size cap. `PLEDGE_MAX_BODY_SIZE` and `PLEDGE_REQUEST_TIMEOUT` now accept only a positive whole number and otherwise keep the default, with a warning.
- **CSP reports have their own rate-limit bucket.** They shared the client's request bucket, so a page emitting violation reports spent that visitor's budget (and, sent first, opened the bucket at the reports' 60-token size).

Production information leaks found by a scanner-style audit:

- **Dotfiles through an encoded backslash (Windows).** `/sub%5c.env` decoded to `sub\.env`, passed the dotfile check (which split on `/` only) and served `public/sub/.env`. Backslash now counts as a separator.
- **`/__pledge_router` is dev-only.** In production it listed every route file, admin and internal API routes included.
- **`/metrics` needs `PLEDGE_METRICS_TOKEN` in production** (404 without one), and labels requests by route pattern: raw paths put reset and magic-link tokens in the metrics and added a label per scanner probe.
- **Error details follow the server's mode, not `NODE_ENV`.** The edge adapters run with `isDev: false` and often no `NODE_ENV`, so action and server-function errors (connection strings, file paths) and 4xx messages reached visitors.
- **`/health` shows memory and uptime only in dev.**
- **`pledge build` skips dotfiles in `public/`** (`.well-known/` stays), so a static host serving the output cannot publish them.
