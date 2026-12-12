---
"pledgestack-shared": minor
"pledgestack-server": minor
---

Log scrubbing by default (ROADMAP-2 goal 163): `scrubSensitiveText` / `scrubError` replace emails, tokens, keys, passwords and JWTs and truncate IP addresses in free text; the framework logger, error reports, trace spans (names, attributes, URL query values) and the request handler's server-error logs use them. Privacy-preserving error reports (goal 166): `reportError` and the new `reportRequestError` send the request without body, cookies, credentials or query values unless allowlisted with `initErrorTracking({ allow: { body, cookies, headers, query } })`; the request handler reports unhandled errors through it.
