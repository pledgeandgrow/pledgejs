---
"pledgestack-bundler-pledgepack": minor
"pledgestack-shared": minor
"pledgestack-server": patch
---

Server bundles from pledgepack (ROADMAP-2 goal 109): `.mdx` routes are now pledgepack server entries too. pledgejs compiles each one to plain JS under `.pledge/gen/server/` and lists that file in the build policy, so a CONTRACT-V3 production build no longer runs esbuild for any server module. `compileMDX` moves to `pledgestack-shared` (still re-exported from `pledgestack-server`); the bundler adapter exports `writeGeneratedServerModule`.
