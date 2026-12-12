---
"pledgestack-server": minor
"pledgestack-auth": patch
"pledgestack-shared": minor
"pledgestack": minor
---

`pledge start` now installs an SSRF guard on the server's `fetch` by default (ROADMAP-2 goal 147): private, loopback and link-local addresses are refused after DNS resolution, the address is pinned for the connection and every redirect hop is re-checked. Configure internal services with `ssrf.allowHosts`; opt out with `unsafe.ssrfGuard: false` (reported). `createSafeFetch` now honours `AbortSignal` and refuses non-HTTP protocols before any DNS lookup.
