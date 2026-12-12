---
"pledgestack": minor
"pledgestack-auth": minor
"pledgestack-server": minor
---

Incident tooling (ROADMAP-2 goal 190): `pledge sessions revoke --all` writes a global session epoch to the shared session store (every instance's `verifySessionAsync` rejects sessions issued before it; `revokeAllSessions()` in `pledgestack-auth`), `pledge sessions revoke --user <id>` revokes one user's sessions, `pledge auth rotate-secret --revoke-all` prints the incident rotation recipe that drops the leaked secret, and `pledge maintenance on [--message] | off | status` puts every Node server instance that reads the maintenance file (`PLEDGE_MAINTENANCE_FILE`, default `.pledge-maintenance.json`; or `PLEDGE_MAINTENANCE=1`) into a 503 page with `Retry-After`, while `/health` and `/ready` keep answering.
