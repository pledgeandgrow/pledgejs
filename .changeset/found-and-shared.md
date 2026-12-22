---
"pledgestack": minor
---

Pages can be found, shared and cached.

**Shared links**

- Every page announces its `opengraph-image.tsx`, at its own address: streamed pages had no tag, and dynamic pages named the pattern (`/blog/:slug`). Static exports draw the images during the build.
- Those images are real PNGs. `sharp` now comes with the package as an optional dependency and runs in a helper process, because the sandboxed server cannot load native modules.
- `og:` and Twitter titles and descriptions follow the page, and social and canonical addresses are absolute when `siteUrl` is set. `theme-color` is sent once.

**Search engines and feeds**

- Without `siteUrl`, nothing points to `localhost` any more: the sitemap and feeds answer 404 in production, and the build says so.
- The sitemap leaves out `noindex` pages and pages behind a login, lists the pages of `generateStaticParams()`, and has `lastmod` only where a date is known (`metadata.lastModified`, or git with the sitemap plugin).
- Feeds take their title, author and language from the new `feed` setting and link to themselves.

**Addresses and caching**

- `/about/` now redirects to `/about` (308). `trailingSlash: true` turns that around; `'ignore'` keeps the old behaviour.
- A page that is the same for everyone and has no form or script is sent as `public, max-age=0, must-revalidate` with an ETag, and without CSRF or action cookies. Every other page stays `no-store`.
- Resized images have the file's hash in their address, so a replaced image reaches visitors at once.

**Safer defaults**

- The starter's `security@example.com` is never published in `security.txt`.
- Importing `pledgestack/server` in a page that runs in the browser is reported with the page, the import and the fix.

**Removed:** `renderOgImage` from the core package. It returned an image that could not be drawn; use `opengraph-image.tsx` or `ImageResponse`.
