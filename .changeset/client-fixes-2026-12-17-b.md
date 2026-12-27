---
"pledgestack-client": patch
"pledgestack-content": patch
"pledgestack-font": minor
"pledgestack-privacy": patch
"pledgestack-html": patch
"pledgestack-core": patch
"pledgestack-state": patch
"pledgestack-mdx": patch
"pledgestack-auth": patch
"pledgestack": patch
---

Client, content and router fixes from the 2026-12-17 audit:

- `useFetch`: the dedup window applies per URL (page 2 within 2 s is fetched), and a slower response for an old URL no longer overwrites newer data.
- `useMutation({ revalidateUrls })` now refetches mounted `useFetch`/`useSWR` hooks for those URLs.
- SPA navigation: `scroll: false` keeps the position, new pages start at the top (or their `#hash`), and Back/Forward restore the position saved under the same path+query key.
- `useSearchParams().getAll()` returns every value of a repeated key; `ReadonlyURLSearchParams` also accepts a `URLSearchParams` or query string.
- `Link` calls the caller's `onClick` first and skips client navigation if it called `preventDefault()`.
- `compileMdx` leaves imports, exports and JSX inside code fences and inline code untouched.
- Markdown: no bold/italic inside inline code, link URLs or image URLs.
- The dev content cache notices added files and fixed invalid files.
- `calculateSizeAdjust` normalises metrics by units-per-em and divides overrides by size-adjust (based on average character width); `generateOptimizedFontCSS` passes the web font's metrics as the target and `fallbackMetrics` as the fallback's (new optional third parameter).
- `encryptField`/`decryptField` keep the value's type (`'5551234'` stays a string); values written by older versions are still read.
- HTML renderer: sprouts from siblings still rendering after a render error no longer appear on the error page.
- Route matching compares specificity segment by segment (`/shop/*path` beats `/:a/:b/:c`).
- `detectLocale` matches region locales exactly (`pt-BR`), falls back to the language, honours q-values and drops `q=0`.
- Store `reset()` keeps array state an array.
- TOTP backup codes use rejection sampling (no modulo bias).
- MDX frontmatter arrays drop item quotes and keep quoted commas.
