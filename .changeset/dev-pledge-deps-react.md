---
"pledgestack-shared": patch
"pledgestack-server": patch
---

`pledge dev` shares pledgepack's pre-bundled React (`node_modules/.pledge-deps/`, pledgepack handoff 5): the dev import map points `react`, its JSX runtimes and `react-refresh/runtime` at those files and loads `react-dom` with React external, so components no longer fail with "Invalid hook call".
