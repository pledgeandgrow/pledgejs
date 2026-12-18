---
'pledgestack': minor
---

`pledge report build`: the build report as `.pledge/report/build.{json,html}`. It shows client JS per route against its budget, the files each route loads, the change since the last build and the size history. `pledge build` keeps that history in `.pledge-cache/build-history.json`, adding an entry only when sizes change, so `pledge verify` rebuilds leave it alone. The page is static HTML with no script.
