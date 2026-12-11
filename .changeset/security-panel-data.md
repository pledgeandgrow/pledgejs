---
"pledgestack-bundler-pledgepack": minor
---

Devtools security panel data (ROADMAP goal 86): `securityPanelData({ routes, policy, facts })` returns, per route, the capabilities used/granted/ungranted, the permissions checked, the validated inputs and the shipped JS against its budget, with warnings; `collectRouteSecurityFacts`/`scanRouteSource` statically find `can`/`assert`/`guard`/`permission:` checks and schema/search-param/action/webhook validation in route files.
