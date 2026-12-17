---
"pledgestack": patch
"create-pledge-app": patch
---

An unmatched URL now renders `app/not-found.tsx` when that file sits next to the root page or layout, as in every create-pledge-app template. The server used to answer a plain-text "Not Found" there, because it only looked for a not-found file with no page or layout beside it. A nested `not-found.tsx` (for example `app/blog/not-found.tsx`) now answers for URLs under its directory.

The `default` and `blog` starters' post pages call `notFound()` for an unknown slug, so a missing post answers 404 with the not-found page instead of a "404" page sent with status 200. The `default` starter's post page sets `hydration = 'none'`: it has no client code, and now ships no JavaScript.
