---
"pledgestack": minor
---

Imports such as `@/components/Button` work in `pledge dev`. They worked in `pledge build` only: the dev server answered "Cannot find package '@/components'". Aliases from `alias` in `pledge.config` and from `paths` in `tsconfig.json` are both followed. In the browser this needs pledgepack 0.6.0.
