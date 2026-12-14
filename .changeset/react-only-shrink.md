---
"pledgestack": minor
"pledgestack-shared": minor
"pledgestack-core": minor
"pledgestack-server": minor
"pledgestack-client": minor
"pledgestack-ws": minor
"pledgestack-renderer-react": minor
"pledgestack-bundler-pledgepack": minor
"pledgestack-bundler-vite": minor
"create-pledge-app": minor
"pledgestack-rss": patch
"pledgestack-mdx": patch
"pledgestack-content": patch
---

**Breaking (0.x minor): PledgeStack is now React only, plain TypeScript, with a smaller CLI.**

Migration notes:

- **Vue, Solid, Svelte.** `pledgestack-renderer-vue`, `-solid` and `-svelte`
  are gone, together with their `create-pledge-app` starters and `.vue` /
  `.svelte` transforms. `framework` accepts only `'react'`; any other value
  fails config validation with a migration message. Stay on `pledgestack`
  0.2.x, or port the app to React.
- **PSX / `.psx` / Rust backend.** `framework: 'pledge'`, the `pledge` template,
  `.psx` / `.ps` files, `config.cargo`, `packages/core/native` (the optional
  native addons) and the PSX VS Code extension are removed. There is no
  replacement: move Rust code behind an HTTP service, or compile it to WASM
  and load it from TypeScript. `useRustQuery` and the other `rust-*` client
  hooks are gone. Runtime helpers are plain TypeScript (`compressResponse`,
  `checkRateLimit`, `kvOpen`… now live in `pledgestack-core`); OG images
  rasterize through the optional `sharp` package only.
- **CLI commands.** `pledge --help` now lists exactly: init, dev, build, start,
  add, verify, doctor, upgrade, deploy, docker, auth, codemod, clean,
  typecheck. Removed, with replacements:
  `create` → `npm create pledge-app@latest`; `test` → `vitest run`;
  `lint` → `eslint .` with `pledgestack-eslint-plugin`; `fmt` → your formatter;
  `info` / `env-check` → `pledge doctor` (env is validated by `pledge dev` /
  `pledge build` from `envSchema`); `check-routes` / `generate-route-types` →
  run inside `pledge build`; `sync-aliases` → run by `pledge init` /
  `pledge upgrade`; `content`, `search`, `docs`, `why`, `analyze`, `bench`,
  `playground`, `storybook`, `remove`, `list`, `update` → no replacement
  (use the upstream tools directly). `pledge add` is reserved for upcoming
  generators; `pledge docker --optimized` and `pledge build --target` are gone.
- **rss / mdx / content.** `pledgestack-rss`, `pledgestack-mdx` and
  `pledgestack-content` are experimental, outside the core release group:
  still published, versioned on their own. `pledgestack/rss` and
  `pledgestack/mdx` re-exports are removed — install the packages directly.
- **Vite.** `bundler: 'vite'` is a dev-only fallback until **2027-06-30**;
  `pledge dev` warns once, `pledge build` keeps refusing it.
- **Deploy.** Node (`pledge start`) and Docker (`pledge docker`) are the
  first-class targets; Cloudflare, Vercel and Netlify are optional
  `pledge deploy` targets.
