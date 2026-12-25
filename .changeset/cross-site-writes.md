---
"pledgestack": minor
---

- **Security: a write from another site is refused without cookies too.** Until now a cross-site request was only checked when it carried cookies, so another site could sign a visitor in to the attacker's account. Webhooks, scripts and API clients are not affected: they are not browsers and send no `Origin`. **If a page of another site posts to one of your routes on purpose** (SAML or `form_post` sign-in, a payment page that returns by POST, an embedded form), allow it before you update: list the origin in `cors.origins`, or use the next line.
- **One route can turn the check off, with a reason.** `export const csrf = false` in a `route.ts` accepts writes from other sites for that route only. `pledge audit` asks for a `// SAFETY:` reason, and `pledge report` names the route when it checks no signature.
