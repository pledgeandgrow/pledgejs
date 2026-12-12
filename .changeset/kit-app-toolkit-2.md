---
"@pledgestack/kit": minor
"pledgestack-api": patch
---

App toolkit (ROADMAP-2 goals 169–179): in-app notifications with read state, permission-aware delivery and an email fallback (`createNotifications`, `<NotificationBell>`); cron schedules that run once per cluster (`createScheduler`, `sqlScheduleStore`) on a durable SQL job backend (`sqlJobBackend`); a jobs dashboard with dead letters and a retry action (`loadJobsDashboard`, `jobRetryAction`, `<JobsDashboard>`); email template previews with sample data (`defineEmail({ preview })`, `renderEmailPreviews`, `emailPreviewRoute`); signed, retried outbound webhooks with a per-endpoint delivery log (`createWebhookSender`); feature flags per tenant and role (`defineFlags`); typed i18n with plurals and locale formatting (`createI18n`); tax and multi-currency helpers on `Money` (`computeTax`, `convertAll`, rounding rules per currency); deterministic invoice and report PDFs (`renderInvoicePdf`, `renderReportPdf`); a SCIM 2.0 provisioning server (`createScimServer`); and accessible charts (`@pledgestack/kit/chart`). `pledgestack-api` exports `cronNextDelay` / `isStandardCron` for kit schedules.
