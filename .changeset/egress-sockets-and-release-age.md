---
"pledgestack-server": minor
"pledgestack-shared": minor
"pledgestack": minor
"create-pledge-app": patch
---

Supply-chain containment: the egress allowlist now reaches below HTTP, and new apps wait a day before installing a new release.

- **Behaviour change: the egress allowlist covers raw TCP and TLS sockets, UDP and DNS**, not only `fetch` and `http(s)`. A package can no longer leave through `node:net`, `node:tls`, `node:dgram`, or by putting data in a hostname and resolving it. Refused connections fail like an unreachable host (`EgressDeniedError` on the socket's `error` event); DNS calls get the error through their callback or promise. Unix sockets and named pipes are not checked.
  - **Action needed:** hosts the server reaches without HTTP (database, Redis, SMTP, a tracing collector) must be in `egress.allow`, as `host` or `host:port`. Inside a request the matched route's own hosts apply, plus that list.
  - `egress: { sockets: false }` limits the allowlist to `fetch` and `http(s)` again.
- **`create-pledge-app` writes `minimumReleaseAge: 1440`** into the new app's `pnpm-workspace.yaml`: pnpm will not install a version published less than 24 hours ago. PledgeStack's own packages are exempt.
