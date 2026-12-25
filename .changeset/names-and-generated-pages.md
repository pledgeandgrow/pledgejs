---
"pledgestack": patch
"create-pledge-app": patch
---

- **People have a name on screen.** With real sign-in, the dashboard starter shows the account's email in the header, the audit log and an order's history, and the admin starter shows the member's name in its audit log. Sessions and the log itself still hold only ids. `pledge add auth` writes `app/lib/accounts.ts` for this.
- **`pledge add resource` makes finished pages.** They have a title, use the starters' own styles, have one `<main>`, and the list leads to each row. Dates are shown as the day that was stored. The command prints the link for your menu, and says when the pages still need a sign-in.
- **The product is called PledgeJS** on the command line, in the starters, in the development tools and as the default page title. The npm package is still `pledgestack`. The codemod `pledgejs-to-pledgestack` renames only the package.
- **A bundler that is stopped by the system says why**, such as too little memory or a binary made for another processor, instead of "exited with code null".
- **Security fix: password guesses sent at the same time all count.** Many wrong passwords sent at once were counted as one, so the lockout per address could be avoided. Now a burst is stopped at the limit (five by default). Refusals thrown as an error count too, and servers that share a store share one count: a store of your own needs the new `increment` for that. The guard also covers `/sign-in`, `/signin`, `/log-in`, `/sign-up`, `/2fa` and `/mfa`, and all its paths under `/api`; `pledge doctor` names sign-ins it does not reach. Counts started before the update begin again.
