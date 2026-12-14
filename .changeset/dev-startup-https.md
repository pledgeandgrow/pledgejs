---
"pledgestack": minor
"pledgestack-server": minor
"pledgestack-bundler-pledgepack": patch
"pledgestack-auth": minor
"create-pledge-app": patch
---

`pledge dev` starts faster and can serve https (ROADMAP-2 goals 117 and 121).

- The Node dev server now opens its port while pledgepack starts; requests wait for the bundler (`startNodeServer({ bundlerReady })`, a failed start answers 503), the dev SSR module hook and esbuild are warmed meanwhile, and the bundler readiness probe polls every 25 ms instead of 200 ms.
- `pledge dev --https` serves over TLS with a self-signed certificate generated at startup with `node:crypto` (ECDSA P-256, 30 days, for localhost, 127.0.0.1, ::1 and the dev hostname), cached in `.pledge/dev-https/`. No download, no `openssl`, nothing added to a trust store; no HSTS from the dev server. `Secure` and `__Host-` cookies work as in production.
- `SessionManager#sessionToken(cookieHeader)` and `sessionCookieName` read the session cookie under the name the manager issues (`__Host-pledge_session` when Secure). The saas starter's session route used a hard-coded `__pledge_session` and never found its own `__Host-` cookie; it now uses `sessionToken()`.
- New `pledgestack/config` entry: `defineConfig` without the CLI. The saas starter's config imports it, so its session route (which imports the config) no longer pulls the CLI barrel into the server graph.
