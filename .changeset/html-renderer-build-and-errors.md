---
"pledgestack-html": patch
"pledgestack-core": patch
"pledgestack-server": patch
"pledgestack": patch
---

`render: 'html'` fixes:

- **`pledge build` works for html apps.** Prerendering (`generateStaticPages`) and the static export rendered every page with React, so any `render: 'html'` app, the blog starter included, failed with "Objects are not valid as a React child". They now render through the html adapter and write its document.
- **`error.tsx` works in html apps.** A page that throws renders the nearest error file inside the layouts above it. Without one, the error reaches the server's 500 handling. The server no longer re-runs a failing html page through the RSC and SSR stream paths; the html adapter buffers them anyway, so they only rendered the page again.
- **`srcdoc` takes only `SafeHtml`.** The browser decodes an escaped string back into same-origin markup.
- **Meta refresh:** a `javascript:` target is blocked also without `url=` and in quotes.
- **`aria-*` and enumerated attributes:** `aria-expanded={true}` writes `"true"` (a bare attribute means "unset"), and `aria-pressed={false}`, `draggable={false}` and `spellcheck={false}` are written instead of dropped.

Also, `pledge start` under the permission model no longer adds a separate read grant for every store package when the app path goes through a symlink (macOS `/var`).
