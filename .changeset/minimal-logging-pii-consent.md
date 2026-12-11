---
"pledgestack-shared": minor
"pledgestack-server": minor
"pledgestack-client": minor
"pledgestack-privacy": minor
"@pledgestack/kit": minor
---

Minimal logging, no analytics by default, PII marking (ROADMAP goals 58–60):

- The framework logger truncates client IPs (IPv4 /24, IPv6 /48) by default, drops them with `logging.ip: 'omit'`, and logs full addresses only with `unsafe.fullIpLogging: true` (reported as an opt-out). User identifiers (`userId`, `email`, `username`, …) are redacted — correlate with request IDs. `actionAudit` events carry the truncated address. New `truncateIp`, `ipForLog`, `applyLoggingPrivacy`.
- `WebVitalsMonitor` and client error telemetry send nothing unless an endpoint **and** a passing `consent()` check are configured (breaking for apps that relied on `endpoint` alone: add `consent`).
- `pii(value)` marks personal data (pledgestack-shared, re-exported by pledgestack-privacy): it serialises as `[PII]`, is redacted by the framework logger, `PIIRedactor`, error telemetry and the kit audit log, and `createThirdPartySender` / `assertPiiConsent` refuse to send it without consent. `markPiiFields(row, schema.piiFields)` marks a kit schema's PII columns.
