---
"pledgestack": minor
---

- **`pledge start` answers only to its own host names.** With `siteUrl` set, a request for another name gets a 421, so a foreign page cannot point its own name at your server and read the answers (DNS rebinding). `www.` and the name without it both work, and so do `localhost`, IP addresses, and proxy names without a dot such as `app:3000`. **If your app is reached under more names, list them before you update:** `allowedHosts: ['shop.example.com', '*.example.org']`. Refused names are in the log. `/health`, `/ready` and `/metrics` answer under any name. Without `siteUrl` and `allowedHosts` nothing is checked, and `pledge start` warns.
- **`pledge dev` can be opened under another name.** `allowedHosts` counts for pages, forms and WebSockets, the name given to `--hostname` works, and so does the computer's address in your network.
