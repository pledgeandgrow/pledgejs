---
"pledgestack": minor
---

Codemods (ROADMAP goal 88):

- `pledge upgrade` now applies breaking-change codemods to `pledge.config.*`
  when the upgrade crosses the release that introduced them (never to app
  source). `--check` lists them; `--skip-codemods` skips them. The first one,
  `react-only-config` (0.3.0), removes `cargo`, `framework: 'pledge'` and
  removed bundlers (`rollup`/`turbopack`/`rsbuild`/`webpack`), and flags
  `framework: 'vue' | 'solid' | 'svelte'` with a TODO.
- The Next.js migration codemods now emit imports that exist
  (`pledgestack/client`, `pledgestack/server`, `pledgestack/image`,
  `pledgestack/font` instead of `pledge/*` and `pledgestack/router`), and no
  longer produce invalid code: `next-dynamic-to-lazy` balanced its parens,
  `api-routes-to-route-handlers` makes `GET` async for `await req.json()`,
  `getStaticPaths` becomes a working `generateStaticParams`, and
  `getStaticProps` is kept as a data function instead of being deleted.
- Removed `use-client-to-pledge-client`: it rewrote React's standard
  `'use client'` into a directive nothing in PledgeStack reads. Keep
  `'use client'`.
