---
'create-pledge-app': patch
---

Starter templates: fixes, accessibility and less client JavaScript.

- api, saas and portfolio ship 0 kB of client JavaScript (`hydration: 'islands'`).
- saas: the demo `POST /api/session` sign-in answers 404 in production.
- api: request bodies are validated with a kit schema (unknown keys and client ids dropped, field errors returned), the list is paged, the store is capped, and `/api` lists the endpoints.
- portal: invites carry a single-use, hashed token that expires after 7 days, with an accept page; the team page shows each invite's status.
- dashboard: a new order always starts `pending`; a client can no longer set its status.
- ecommerce: admin links show only to staff, an empty cart gives a 422 instead of a 500, the search box is labelled, and empty results say so.
- blog, portfolio: content lives in one typed file; blog and api get error pages, admin gets a loading page.
- Every template: error pages reload without JavaScript, navs wrap on small screens, skip links, heading order, table header scopes, and working footer links.
