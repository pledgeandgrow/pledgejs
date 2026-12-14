---
"pledgestack-server": patch
---

Two fixes found by the browser security suite (ROADMAP goal 93): HTML returned by a route handler is now buffered so its inline scripts are hashed into the CSP (it previously fell back to `script-src 'unsafe-inline'`), and the `pledge_at` action token issued on a page that sets the session/CSRF cookie for the first time is bound to those new cookie values, so the next form post or action call verifies.
