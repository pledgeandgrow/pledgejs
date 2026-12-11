---
"pledgestack": minor
---

`pledge add` generators (ROADMAP goals 81–82): `pledge add resource <name> [field:type…]` scaffolds a tenant-scoped schema, permissions, table page (DataTable + CSV export route), form page, actions and a numbered migration; `pledge add auth` adds `defineAuth` presets, a users table, a CSRF-checked login with lockout and a session lookup; `pledge add payments [stripe|generic]` adds Money totals, a provider-agnostic checkout action and a verified, idempotent payment webhook. Existing files are never overwritten (only `pledge:stub` placeholders).
