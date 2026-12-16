# pledgestack-privacy

Privacy and compliance utilities: consent management (HMAC-signed cookies), GDPR/CCPA request handling, PII detection and masking, retention policies, field encryption and transport-security helpers.

> Internal package of [PledgeStack](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/privacy`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/privacy`. Requires Node.js >= 20.

## Usage

```ts
import { PIIRedactor } from 'pledgestack/privacy';

const redactor = new PIIRedactor();
console.log(redactor.redactString('Contact jane@example.com'));
console.log(redactor.redactObject({ email: 'jane@example.com', password: 'hunter2' }));
```

## API

- Consent: `ConsentManager` (HMAC-signed consent cookies), `DEFAULT_BANNER_TEXT`, and a consent ledger: `createConsentLedger`, `memoryConsentStore`, `sqlConsentStore`, `consentEventsTableSql`.
- Data-subject requests: `GDPRManager`, `CCPAManager`, `createDsarWorkflow`, `dsarHandler`, `memoryDsarStore`.
- PII: `PIIRedactor` (`redactString`, `redactObject`), `defaultRedactor`, `createThirdPartySender` (refuses to send personal data without consent).
- Personal-data markers: `pii(value, category?)` boxes a value that renders as `[PII]` (`PII_REDACTED`) when stringified or serialized; read it with `revealPii` / `revealAllPii`. Also `isPii`, `piiCategory`, `markPiiFields`, `containsPii`, `redactPii`, and `assertPiiConsent` (throws `PiiConsentError` without consent).
- Retention: `RetentionManager`, `defineRetention`, `parseRetentionDuration`, `retentionStatement`, `runRetention`, `scheduleRetention`.
- Data residency: `defineResidency`, `ResidencyError`.
- Documentation: `ComplianceDocGenerator` (data-flow, processing-record and DPIA templates from config).
- Analytics without personal data: `createAnonymousAnalytics`, `trackPageview`, `memoryAnalyticsStore`, `sqlAnalyticsStore`, `analyticsTableSql`.
- Encryption: `EncryptionManager` (field-level AES-GCM).
- Transport: `createTransportSecurityMiddleware`, `getHSTSHeader`, `meetsTLSMinimum`, `tlsVersionResponse`.
- Config: `resolvePrivacyConfig`, `DEFAULT_PRIVACY_CONFIG`, `isFeatureAllowed`, `getEnabledFeatures`.

## Notes

These helpers support compliance work; they do not make an application compliant on their own.

## License

MIT
