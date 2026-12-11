---
"pledgestack-auth": minor
---

Auth presets (ROADMAP goal 66): `defineAuth({ providers, mfa, passkeys, passwordReset, lockout })` resolves configuration into the existing session, OAuth (Google/GitHub/Microsoft endpoint presets or custom OIDC), TOTP-with-replay-guard, WebAuthn and lockout pieces, with https-only provider URLs. New `passwordResetTokens()` issues signed, expiring reset tokens that become invalid once the password changes.
