---
"pledgestack-core": patch
"pledgestack": patch
---

Router: a root catch-all route (`app/[...slug]/page.tsx`, pattern `/*slug`)
now matches every path; it used to compile to a regex that required `//` and
matched only `/`. A trailing slash no longer leaks into catch-all params
(`/docs/a/b/` gives `rest: 'a/b'`, not `'a/b/'`). Both found by the new
router fuzz suite.
