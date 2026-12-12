---
"pledgestack-auth": minor
---

Account-takeover protections: `CredentialStuffingDetector` (many accounts or many failures from one source), `checkBreachedPassword` / `validateNewPassword` (Have I Been Pwned k-anonymity range check, on by default, `breachedCheck: false` to opt out) and `NewDeviceNotifier` (one notice per unseen device, HMAC-only storage, truncated IP).
