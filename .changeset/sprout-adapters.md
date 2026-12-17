---
"pledgestack": minor
"create-pledge-app": minor
---

Sprouts without React: `pledgestack/sprout` grows sprouts with no framework loaded and adds `vanillaSprout(name, { render?, grow })` (server HTML through `pledgestack/html`'s rules; plain DOM code in the browser) and `registerSproutAdapter` for other runtimes. Vanilla sprouts also render inside React-rendered pages. Generated sprout entries import from `pledgestack/sprout`, and an app whose client code is only sprouts gets a runtime entry that loads no React. Sprout and island entries import files with their extension, so `*.sprout.ts` files load in `pledge dev`. `sprout()` accepts interface prop types. The admin starter's chart is now a sprout.
