---
"@pledgestack/secret": minor
"pledgestack-auth": minor
---

Secret rotation without restart (ROADMAP-2 goal 148): `rotatingSecret(source, { refreshMs, overlapMs })` re-reads an env or file source, `accepted()` keeps replaced values valid through the overlap, and `SessionManager({ keyring: rotating.keyring() })` signs with the current key and verifies with every accepted one. `AuthConfig.secret` is optional when `keyring` is set.
