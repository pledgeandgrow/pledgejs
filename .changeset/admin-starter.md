---
"create-pledge-app": minor
"@pledgestack/kit": patch
---

New `admin` starter (ROADMAP-2 goal 168): users with role changes, a roles matrix, tenants, the audit log viewer, tenant settings with server-evaluated feature flags, the jobs dashboard with a retry button, the notification bell and email previews at `/dev/emails`, all on `@pledgestack/kit`, building with `security: 'strict'`. The overview's sign-ups chart is the only client JS (an island). The portal starter's invite email moves to `app/lib/emails.ts` with preview data. Kit: `<Chart>` ids no longer come from `useId()` (they differed between the page render and the island hydrating on its own); pass `id` when one page shows two charts with the same title.
