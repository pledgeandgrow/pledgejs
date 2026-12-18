---
'create-pledge-app': minor
---

The default template ships no JavaScript on its pages: `hydration: 'islands'` in `pledge.config.ts`, so pages are server-rendered HTML and only `*.island.tsx` components a page imports reach the browser. Every route went from about 82 kB (brotli) of client JS to 0 kB. The error page's reload button is now a plain link. A page can still opt back in with `export const hydration = 'full'`.
