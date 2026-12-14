---
"create-pledge-app": minor
"@pledgestack/kit": minor
---

Toolkit starters (ROADMAP goals 83–85): `dashboard` is now a working admin app (tenant-scoped orders table with URL state, CSV export, validated create form, role-gated refunds, audit log), `ecommerce` a store (server-priced cart, checkout with a pluggable payment provider, signed idempotent payment webhook, staff inventory table) and the new `portal` template a client portal (per-client tenancy, invites through a dev inbox, sniffed uploads, signed expiring downloads). Toolkit starters add `@pledgestack/kit` to the generated `package.json`. `@pledgestack/kit` adds `verifyCsrf(request, token)` for handlers that read multipart bodies themselves.
