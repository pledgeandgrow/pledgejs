---
"pledgestack-auth": minor
"@pledgestack/kit": minor
"pledgestack-shared": minor
"pledgestack": minor
---

Security depth (ROADMAP-2 goals 141–143, 156): step-up authentication (`checkStepUp`, `requireStepUp`, `markStepUp`, `action({ stepUp })`); `SessionManager.onPermissionsChanged(userId)` revokes every session of a user whose roles changed; the kit audit log is hash-chained by default (`prevHash`/`hash`, `jsonlAuditSink`, `verifyAuditChain`) and `pledge audit verify-log <file>` checks the chain; `action({ replay })` makes submission tokens single-use and expiring (replays get 409). Sessions now carry `iat`.
