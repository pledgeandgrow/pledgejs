---
"pledgestack-server": minor
"pledgestack-bundler-pledgepack": minor
"pledgestack-shared": minor
---

Devtools Security panel in `pledge dev` (ROADMAP-2 goal 122, ROADMAP goal 86). The dev overlay adds a "Security" button (or Alt+Shift+S) that opens a panel listing every route with the capabilities it uses, is granted and is not granted, the permissions it checks, the inputs it validates, and the JS it ships against its budget. The current page is highlighted, and warnings are shown for ungranted capabilities, over-budget JS, and data reads without a permission check. The data is served by `pledge dev` at `/__pledge__/security-panel.json` and is never served outside dev. It comes from the new optional `BundlerAdapter#securityPanel()`, which pledgepack implements with `devSecurityPanel()`: it uses the dev build policy, plus the last build's manifest when there is one, and otherwise the declared `export const capabilities`.
