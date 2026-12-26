# PledgeJS Roadmap 3: goals 201–300

Being found, being shared, being fast, staying safe: SEO, AI search, social
images, icons, speed and security. Continues [ROADMAP.md](./ROADMAP.md) (1–100)
and [ROADMAP-2.md](./ROADMAP-2.md) (101–200).

**Rules** (same as before):
- `[x]` only when a test or command in CI proves it, named on the goal.
- `[~]` when partly done: say what is left.
- **PP** marks a goal whose main work is in pledgepack.

**Where this list comes from** (2026-12-22): the code of both projects, plus a
production build of the dashboard starter with extra pages, requested over
HTTP. Section A holds what that test showed to be wrong today; "seen" means it
was observed, "read" means it was found in the code only. The rest is missing,
not broken.

**What already works, so it is not a goal here:** per-page metadata, canonical
links, JSON-LD helpers, sitemap/robots/RSS generation, `opengraph-image.tsx`
routes, brotli for scripts and styles, long-term caching, `modulepreload`,
pages without JavaScript, SRI, strict CSP, Trusted Types, passkeys, CSRF and
the SSRF guard.

**Limits to keep in mind**
- Nobody can promise a ranking or a citation. Each goal is about what we
  control: correct, complete, fast, readable output.
- Nothing here may contact an outside service unless the app turns it on.

## Start here

| Order | Goals | Why first |
|---|---|---|
| 1 | 201–206 | A shared link shows no image, or the wrong title |
| 2 | 207–212 | Search engines get wrong addresses and private pages |
| 3 | 213, 280, 281 | Public pages cannot be cached at all |
| 4 | 241–244 | The basics for AI search, small to build |
| 5 | 264, 265 | One source image gives every icon |

---

## A. Broken today (201–217)

201. [x] **Pages announce their social image.** A page with `opengraph-image.tsx` gets no `og:image` tag when it is streamed, which is the normal production path (seen). *Done when:* a built app has the tag on streamed, buffered and prerendered pages. *Proof:* `packages/renderer-react/src/layout-metadata.test.ts`, `packages/cli/src/commands/static-images.test.ts`, `scripts/new-app-check.mjs`. Static exports draw the images during the build.
202. [x] **Correct image address on dynamic pages.** The buffered path writes the pattern, `/blog/:slug/opengraph-image`, not the page's own address (read). *Done when:* a test for `/blog/hello` fetches the address in the tag and gets that page's image. *Proof:* `packages/renderer-react/src/layout-metadata.test.ts`, `packages/server/src/image-transform.test.ts`, `scripts/new-app-check.mjs`.
203. [x] **Social images are real PNGs.** Without `sharp` the route answers SVG, which the large social networks do not show (seen). With `sharp` the PNG is empty, because the HTML sits in a `foreignObject` the rasterizer ignores (seen). Use the layout engine that `ImageResponse` already has. *Done when:* a test compares pixels of the PNG with a golden file. *Proof:* `packages/server/src/image-transform.test.ts`, `scripts/new-app-check.mjs`. Checked by size and pixels, not a golden file: text uses the fonts of each machine.
204. [x] **Image resizing works after a plain install.** `sharp` is not a dependency of the published package, so every variant returns the original file (seen). *Done when:* the new-app check asks for a 640-pixel AVIF and gets one. *Proof:* `scripts/new-app-check.mjs`, `packages/server/src/image-transform.test.ts`. `sharp` runs in a helper process, because the sandboxed server cannot load native modules.
205. [x] **Absolute addresses in social and canonical tags.** `og:image="/a.png"` and `canonical="/pic"` are sent as written (seen). Resolve them against `siteUrl`. *Done when:* no relative URL is left in those tags in any render path. *Proof:* `packages/shared/src/route-head.test.ts`, `packages/renderer-react/src/layout-metadata.test.ts`. Needs `siteUrl`; the build warns without it.
206. [x] **Page title and description reach the social tags.** A page titled "Post" is shared as "Admin Dashboard", taken from the layout (seen). *Done when:* `og:title`, `og:description` and the Twitter tags follow the page unless it sets its own. *Proof:* `packages/shared/src/route-head.test.ts`.
207. [x] **No `localhost` in production.** Without `siteUrl`, robots.txt, the sitemap and feeds point to `http://localhost:3000` (seen). *Done when:* `pledge build` warns, strict mode fails, and those routes never send a localhost address in production. *Proof:* `packages/server/src/seo-routes.coverage.test.ts`. The build and `pledge start` warn. Strict mode warns too instead of failing: no localhost address is sent any more, and private strict apps need no public address.
208. [x] **The sitemap leaves out private pages.** It lists pages marked `noindex` and pages behind a login (seen). *Done when:* a test app's sitemap has only public, indexable pages. *Proof:* `packages/server/src/public-pages.test.ts`, `packages/server/src/seo-routes.coverage.test.ts`, `packages/sitemap/src/built-pages.test.ts`.
209. [x] **Dynamic pages are in the sitemap.** `/blog/[slug]` is skipped, although prerendered pages know their parameters (read). *Done when:* every prerendered page is listed. *Proof:* `packages/server/src/public-pages.test.ts`, `packages/sitemap/src/built-pages.test.ts`.
210. [x] **Honest `lastmod`.** Every page claims it changed today (seen), so search engines learn to ignore the field. *Done when:* the date comes from the content or git, or is left out. *Proof:* `packages/server/src/seo-routes.coverage.test.ts`, `packages/sitemap/src/built-pages.test.ts`. `metadata.lastModified`, or the last git commit with the sitemap plugin.
211. [x] **One `theme-color` tag.** Set in both metadata and viewport, it is sent twice (seen in the dashboard starter). *Done when:* a duplicate-tag test covers all head tags. *Proof:* `packages/shared/src/route-head.test.ts`, `packages/renderer-react/src/layout-metadata.test.ts`, `scripts/new-app-check.mjs`.
212. [x] **One address per page.** `/post/hello` and `/post/hello/` both answer 200 (seen). Add a `trailingSlash` setting. *Done when:* the other form redirects with 308. *Proof:* `packages/server/src/public-pages.test.ts`, `scripts/new-app-check.mjs`.
213. [x] **Public pages can be cached.** Even a page without user data is sent with `no-store` and a new CSRF cookie (seen). *Done when:* a public page has neither, and a page with a form still passes the CSRF tests. *Proof:* `packages/server/src/public-pages.test.ts`, `packages/server/src/action-security.test.ts`, `scripts/new-app-check.mjs`. Only for requests without cookies or credentials.
214. [x] **Feeds describe the site.** They are titled "RSS Feed", and the Atom feed has no link to itself (seen). *Done when:* title, author and self link come from the config and both feeds validate. *Proof:* `packages/server/src/seo-routes.coverage.test.ts`. Checked by the tags each format requires, not by an outside validator.
215. [x] **No placeholder security contact goes live.** New apps publish `security@example.com` in `security.txt` (seen). *Done when:* a production build fails or omits the file until it is changed. *Proof:* `packages/server/src/public-pages.test.ts`, `packages/cli/src/commands/build-static-site.test.ts`, `scripts/new-app-check.mjs`. The file is left out, with a warning.
216. [x] **Replaced images reach visitors.** Variants are cached for a year under an address that stays the same when the file changes (seen). *Done when:* the address has a content hash, and swapping the file changes it. *Proof:* `packages/server/src/image-transform.test.ts`.
217. [x] **A clear error for server code in a client page.** Importing `pledgestack/server` there fails with "Cannot resolve 'esbuild'" (seen). *Done when:* the message names the page, the import and `hydration = 'none'`. **PP** *Proof:* `scripts/new-app-check.mjs`.

## B. Page metadata (218–230)

218. [x] **Title templates.** `{ template: '%s · Acme', default: 'Acme' }` in a layout. *Done when:* tests cover nesting, override and absolute titles.
    *Done:* `packages/shared/src/metadata.test.ts`.
219. [~] **Languages.** `alternates.languages` writes `hreflang` tags with `x-default`; today only the sitemap can. *Done when:* tests check that every pair links back.
    *So far:* `alternates.languages` writes the links. Nothing checks yet that every pair links back.
220. [x] **Full Open Graph set.** Image width, height, alt and type; locale; article dates, authors and tags; video and audio. *Done when:* the types cover them and a golden file pins the tags.
    *Done:* `packages/shared/src/metadata.test.ts` pins every tag.
221. [x] **Typed robots rules.** `index`, `follow`, `max-image-preview`, `max-snippet`, `unavailable_after` instead of a free string. *Done when:* typetests reject an unknown rule.
    *Done:* `typetests/metadata.typetest.ts`.
222. [x] **Structured data adds up.** A page's JSON-LD replaces the layout's (read), so an article loses its organization. *Done when:* both are sent, merged by `@id`.
    *Done:* `packages/shared/src/metadata.test.ts`.
223. [x] **More structured data types.** Software, event, course, video, job posting, local business, review, how-to, dataset. *Done when:* each has a typed helper and a validated example.
    *Done:* `packages/seo/src/more-schemas.test.ts`.
224. [~] **Structured data checked at build.** Missing required fields are reported with file and line. *Done when:* a fixture with an incomplete Product warns, and fails in strict mode.
    *So far:* `checkStructuredData()` names missing fields, and `pledge seo` reports them per page. Not by the build, not with file and line.
225. [~] **Breadcrumbs from the route tree.** Names come from page titles. *Done when:* a nested page has a visible trail and matching JSON-LD from one source.
    *So far:* `Breadcrumbs` and `breadcrumbData` show a trail and its JSON-LD from one list. The list is written by hand, not read from the route tree.
226. [x] **`pledge seo` audit.** Missing or duplicate titles and descriptions, no `h1`, broken links, pages nobody links to, missing alt text, redirect chains. *Done when:* a seeded app shows each finding, with `--json` for CI.
    *Done:* `pledge seo`; `packages/cli/src/commands/seo.test.ts` seeds each finding.
227. [ ] **Share preview in dev.** The dev panel shows the current page as a search result and as a card on the main networks, with warnings. *Done when:* a browser test opens it on a page with a missing image.
228. [x] **`noindex` outside production.** Preview and staging deployments send `X-Robots-Tag: noindex`. *Done when:* a test covers production, preview and an explicit override.
    *Done:* `packages/server/src/seo-files.test.ts`.
229. [ ] **Real status codes under streaming.** A page that calls `notFound()` or redirects after the first bytes still tells crawlers so. *Done when:* tests cover both, before and after the shell is sent.
230. [~] **Site verification tags.** Typed fields for Google, Bing, Yandex, Pinterest and Facebook. *Done when:* a golden file pins them.
    *So far:* `metadata.verification` writes the tags for all five. No golden file pins them.

## C. Crawling and indexing (231–240)

231. [~] **`app/robots.ts`.** Rules per crawler from code. *Done when:* the output is tested, and conflicts with `noindex` pages are reported.
    *So far:* `app/robots.ts` works and is tested. Conflicts with `noindex` pages are not reported.
232. [~] **`app/sitemap.ts`.** Async entries from a database. *Done when:* 100,000 entries stream without loading all in memory.
    *So far:* `app/sitemap.ts` works, async included. The list is held in memory.
233. [~] **Sitemap index.** Split at 50,000 addresses or 50 MB. *Done when:* a test crosses both limits.
    *So far:* Split at 50,000 addresses, with a test. The 50 MB limit is not checked.
234. [~] **Image, video and news sitemaps.** *Done when:* each output passes its schema.
    *So far:* `app/sitemap.ts` entries can list images. Video and news are missing, and no test checks a schema.
235. [x] **Only useful sitemap fields.** Drop `changefreq` and `priority` by default; Google ignores both. *Done when:* they appear only when set by hand.
    *Done:* `packages/server/src/seo-files.test.ts`.
236. [ ] **IndexNow.** Tell Bing and others about changed pages after a deploy, off by default. *Done when:* a test server receives only the changed addresses.
237. [~] **Redirects as config.** Typed `redirects` with a check for loops, chains and dead targets. *Done when:* `pledge build` fails on a loop.
    *So far:* Chains are joined and a loop stops `pledge build` and `pledge start`. Dead targets are not reported.
238. [ ] **Moved pages keep their links.** Renaming a route suggests a redirect. *Done when:* a two-build test reports the lost address.
239. [ ] **Filter pages do not flood the index.** Canonical and indexing rules for query parameters on tables and shops. *Done when:* the ecommerce starter indexes one address per product list.
240. [~] **Crawler report.** `pledge crawl` visits the built app as a search engine without JavaScript and lists what it can read. *Done when:* text that exists only after hydration is reported.
    *So far:* `pledge seo` visits the site without JavaScript. It does not say which text appears only after hydration.

## D. AI search and assistants (241–252)

241. [~] **AI crawler policy.** One setting that separates search and answers (OAI-SearchBot, Claude-SearchBot, PerplexityBot), requests made for a user, and training (GPTBot, ClaudeBot, CCBot, Google-Extended). *Done when:* `allow search, refuse training` gives the right robots.txt from a dated bot list.
    *So far:* `aiCrawlers: 'allow' | 'no-training' | 'block'`, tested. The list of crawlers carries no date.
242. [~] **`llms.txt` and `llms-full.txt`.** Generated from public pages and their descriptions. It is a young convention and not every engine reads it. *Done when:* private and `noindex` pages never appear.
    *So far:* `/llms.txt` lists public pages only, with a test. There is no `llms-full.txt`.
243. [~] **Pages as Markdown.** `/guide.md` or `Accept: text/markdown` returns the same content without menus. *Done when:* the text matches the HTML page, with the same access checks and a canonical link.
    *So far:* `/about.md` gives the content with the same access checks. `Accept: text/markdown` and a canonical link are missing.
244. [ ] **Everything important is in the HTML.** Most AI crawlers do not run JavaScript. *Done when:* the build warns if a page's main text is only drawn in the browser.
245. [ ] **Answer blocks.** Components for question and answer, definition, steps, comparison and key facts, with visible text and structured data from one source. *Done when:* a test shows they cannot differ.
246. [ ] **Sources and authors.** `<Cite>`, author and "last reviewed" components with matching markup. *Done when:* the blog starter uses them and the markup validates.
247. [ ] **Stable links to sections.** Headings get lasting ids and a copy-link button. *Done when:* rewording a heading keeps the old link working.
248. [ ] **One description of the organization.** Name, logo, profiles and contact set once and reused in JSON-LD, feeds and `llms.txt`. *Done when:* a test finds no conflicting values.
249. [ ] **AI readiness score.** `pledge seo --ai` checks text without JavaScript, heading order, answers near the top, dates, authors and structured data. *Done when:* every finding names a file and a fix.
250. [ ] **Visits from AI, privately.** Count crawler visits and referrals from assistants on the server, without cookies or outside services. *Done when:* the ops console shows them and no IP address is stored.
251. [ ] **App as tools.** Expose chosen server actions to assistants as an MCP server, with the same permissions, validation and audit log. *Done when:* a tool call without the permission is refused in a test.
252. [ ] **Docs an agent can use.** Publish our own docs as Markdown with `llms.txt`, and ship `AGENTS.md` in every starter. *Done when:* the docs-example check also covers the Markdown version.

## E. Social images and banners (253–263)

253. [ ] **Ready-made card designs.** Article, product, profile, docs, event and changelog; pass a title and a brand color. *Done when:* each has a golden image in light and dark.
254. [ ] **A card for every page by default.** Pages without their own image get one from the title, logo and colors. *Done when:* a new app has a valid card on every public page with no code.
255. [ ] **Your fonts in cards.** Load the app's fonts, with fallback for emoji, Arabic, Hebrew, Chinese, Japanese and Korean. *Done when:* golden images cover each script.
256. [ ] **Better card layout.** Wrapping rows, gradients, background images, shadows, line clamp; unsupported CSS is an error with the property name. *Done when:* a layout fixture passes for each.
257. [ ] **Text that always fits.** Long titles shrink or clamp. *Done when:* a test with 5 to 200 characters never overflows.
258. [ ] **Cards made at build time.** Static pages get theirs as hashed files. *Done when:* a built blog renders no card at request time.
259. [ ] **Fast cards at run time.** Rendered in a worker, cached by content. *Done when:* the second request takes under 5 ms and page latency stays flat during rendering.
260. [ ] **Right size per network.** 1200×630, square and tall versions, under each network's file limit. *Done when:* the build reports an image that is too big or too small.
261. [ ] **README and release banners.** `pledge banner` makes the repository banner and release image from the same designs. *Done when:* our two READMEs use its output.
262. [ ] **Card editor in dev.** Change the text, see it live, for every page. *Done when:* a browser test edits a design and sees the new image.
263. [ ] **Alt text for every card.** *Done when:* a card without it is a build warning.

## F. Icons (264–270)

264. [ ] **All icons from one file.** `app/icon.svg` or `icon.png` gives favicon.ico, SVG, the Apple icon and 192/512 app icons. *Done when:* a new app with one file has every size and tag.
265. [ ] **Icon file names that just work.** `app/icon.*` and `app/apple-icon.*`, also per section and from code. *Done when:* tags and hashed addresses are correct in dev, production and exports.
266. [ ] **Web app manifest.** `app/manifest.ts`, typed, with name and colors from the metadata. *Done when:* Chromium accepts the app as installable.
267. [ ] **Maskable and one-color icons.** With a safe-area check. *Done when:* a logo that would be cut off is reported.
268. [ ] **Dark mode favicon.** *Done when:* a browser test sees the icon change with the color scheme.
269. [ ] **App icon components.** Import an SVG set, ship only the icons used, inline or as a sprite. *Done when:* using 5 of 1,000 icons ships 5. **PP**
270. [ ] **Status in the favicon.** An unread badge, set from the notifications kit. *Done when:* a browser test sees the count appear and clear.

## G. Images and fonts (271–279)

271. [ ] **Imported images know their size.** `import hero from './hero.jpg'` gives width, height, blur and a hashed address. *Done when:* a page using it has no layout shift. **PP**
272. [ ] **No upscaled variants.** A 64-pixel image is offered at up to 1,920 pixels today (seen). *Done when:* the list stops at the original size.
273. [ ] **Main image first.** `priority` also sends a preload with `imagesrcset`. *Done when:* the browser requests it before scripts in a trace test.
274. [ ] **Find the main image for you.** Dev names the largest element and says when it loads late. *Done when:* a fixture with a lazy hero image shows the warning.
275. [ ] **Images from other hosts.** An allowlist with size, type and time limits through the SSRF guard. *Done when:* private addresses, redirects to them and oversized files are refused.
276. [ ] **Different crops per screen.** Art direction and a focal point. *Done when:* phone and desktop get different crops in a browser test.
277. [ ] **Video component.** Poster, captions, lazy loading and no autoplay with sound. *Done when:* it passes the accessibility suite.
278. [ ] **Google fonts hosted by the app.** Downloaded at build and checked against a lockfile; today the visitor's browser contacts Google (read). *Done when:* a page with a Google font makes no outside request.
279. [ ] **Fonts cut to the characters used.** With matching fallback sizes. *Done when:* a Latin page loads under 30 kB of fonts and shifts by 0. **PP**

## H. Speed (280–290)

280. [ ] **Static pages skip the renderer.** Serve the finished HTML with an ETag and precompressed brotli. *Done when:* the load test shows at least 10× the requests per second of a rendered page.
281. [~] **Brotli or zstd for HTML, off the main thread.** Pages use gzip through a blocking call (read). *Done when:* p99 latency under load falls and HTML is smaller. The BREACH rules stay.
    *So far:* Pages are sent as brotli, gzip or plain, as the client asks. Compressing still blocks the main thread.
282. [ ] **Early hints.** Send styles and preloads as a 103 answer while the page renders. *Done when:* a trace shows styles requested before the HTML arrives.
283. [ ] **Instant next page.** Speculation rules for safe links only: never sign-out, forms or pages with side effects. *Done when:* a browser test sees the prerender and the CSP allows it.
284. [ ] **Back button is instant.** Public pages qualify for the browser's back/forward cache; private ones do not stay after sign-out. *Done when:* browser tests prove both.
285. [ ] **Smooth page changes.** View transitions with reduced-motion support. *Done when:* they add no JavaScript to static pages.
286. [ ] **Server timing.** `Server-Timing` for data, render and cache, in dev and for admins only. *Done when:* a test shows public visitors never get it.
287. [ ] **Speed budget per page.** LCP, INP, CLS and bytes checked in CI for every starter; finishes goal 195. *Done when:* a seeded slow page fails the job.
288. [ ] **Styles per page.** Send only the CSS a page uses, inline when tiny. *Done when:* no starter page has more than 10 kB of unused CSS. **PP**
289. [ ] **Rebuild only what changed.** 2,000 unchanged modules take 2.7 s, the same as a first build (measured 2026-12-22). *Done when:* the second build takes under 0.5 s and is byte-identical. **PP**
290. [ ] **Smaller updates for returning visitors.** Compression dictionaries send only the difference from the version already cached. *Done when:* a one-line change costs a returning visitor under 5 kB. **PP**

## I. Security (291–300)

291. [~] **Image and card addresses cannot be abused.** Only sizes the app uses, or signed ones; limits on work in progress. *Done when:* 10,000 made-up sizes do not raise CPU use or disk use past the limit.
    *So far:* Work in progress and memory are limited, and results are kept. Sizes are not signed, so made-up ones still cost CPU up to the limit.
292. [ ] **Safe image decoding.** Pixel limits exist, but decoding runs inside the server process. Move it to a separate process with a time limit and no network or secrets. *Done when:* decompression bombs and broken files leave the server running.
293. [ ] **Uploaded and app SVGs are cleaned.** Today they are checked or served with restrictions. Remove scripts, outside links and event handlers as well, so a safe SVG can be shown inline. *Done when:* the attack corpus runs nothing in three browsers.
294. [ ] **Location data removed from photos.** EXIF is dropped from uploads and variants by default. *Done when:* a photo with GPS data comes out without it.
295. [ ] **No secrets in public output.** Metadata, JSON-LD, sitemaps, feeds, `llms.txt`, Markdown pages and cards go through the same secret and private-data checks as pages. *Done when:* a `Secret` or a masked field in any of them fails a test.
296. [ ] **Real crawlers only.** Verify Googlebot, Bingbot and AI crawlers by published address ranges or signed requests before giving them special limits. *Done when:* a faked user agent gets no extra allowance.
297. [ ] **Scraping limits.** Per-visitor budgets for content pages, with a slower path before a block. *Done when:* a test scraper is slowed while normal reading and verified crawlers are not.
298. [ ] **Hidden instructions for AI are found.** Warn when user content contains text people cannot see but assistants read, and mark user content in Markdown output. *Done when:* a corpus of hidden-text tricks is detected.
299. [ ] **`Integrity-Policy` header.** The browser refuses scripts without a hash, in addition to the CSP; report-only first. *Done when:* a script without SRI is blocked in a supporting browser.
300. [ ] **Sessions tied to the device.** Device-bound sessions where the browser supports them, so a stolen cookie is useless elsewhere. *Done when:* a copied cookie fails from a second browser and others fall back to today's rules.
