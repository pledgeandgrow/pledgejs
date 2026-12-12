---
"pledgestack-server": minor
---

The action-endpoint token cookie is now `__Host-pledge_at` whenever it is issued with `Secure` (https requests, and every request under `NODE_ENV=production`): `Secure`, `Path=/`, no `Domain`, so a sibling subdomain cannot plant or shadow it. On those requests only the `__Host-` name is accepted. Plain-HTTP, non-production servers keep the plain `pledge_at` name. Browsers that still hold an old `pledge_at` cookie get one 403 on their next action call until they load a page (ROADMAP goal 53, SECURITY-100 #23).
