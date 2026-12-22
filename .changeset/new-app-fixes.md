---
"pledgestack": minor
---

What a new app gets now works as written.

- **Tailwind works without installing it.** Stylesheets that use Tailwind are compiled with the version pledgestack ships, in `pledge dev` and `pledge build`. Before, only your own `@theme` colors got classes: `flex`, `p-4` and `bg-[var(--accent)]` did nothing. Live builds need pledgepack 0.6.0.
- **Pages use their layout's `metadata` and `viewport`.** Streamed and prerendered pages ignored them and showed "PledgeStack App" as the title.
- **`app/favicon.ico` is served** at `/favicon.ico` in dev, in production and in static exports.
- **The dev server no longer sends server code to the browser.** API routes, server helpers and pages without client JavaScript answer 403 at their source path: a file is sent only when a client entry imports it, as in production.
- In dev, a page without client JavaScript now loads the CSS its root layout imports.
