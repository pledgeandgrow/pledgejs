---
"pledgestack": minor
---

`pledge doctor --fix` applies safe automatic fixes: creates a missing `app/`, root page or root layout, sets `compilerOptions.jsx`, and adds `.env*` to `.gitignore`. The root-page check no longer mistakes the root layout for the page.
