---
"pledgestack-server": minor
"pledgestack-shared": minor
---

Forms work without JavaScript (ROADMAP goal 63): the server-action endpoint accepts plain `application/x-www-form-urlencoded` / `multipart/form-data` posts. The action id travels in the `$pledge_action` field, a double-submit CSRF token (`_csrf` field == `__pledge_csrf` cookie) is required on top of the origin check, the action receives the submitted `FormData`, and success answers `303` to `$pledge_redirect` (or the same-origin Referer) — Post/Redirect/Get. New `actionForm(action, { csrfToken, redirectTo })` returns the form's `action`, `method` and hidden fields. JSON RPC calls are unchanged; other content types still get 415.
