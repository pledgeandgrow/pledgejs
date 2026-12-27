---
"pledgestack": minor
"@pledgestack/kit": minor
"pledgestack-privacy": minor
"pledgestack-auth": minor
"pledgestack-server": minor
---

Privacy and supply-chain features.

- **Privacy manifest:** `pledge privacy` writes what the app stores and who it talks to: every personal field with its retention, purposes and encryption, every host the app may contact, and where personal fields can flow. `--check` fails on gaps.
- **Retention per field:** `f.email().pii().optional().retain('2y')` with `runFieldRetention` / `scheduleFieldRetention`. The schema needs `{ retentionColumn }`.
- **Purpose-bound access:** `.purpose('billing')`, `definePurposes`, `readForPurpose`. Consent-based purposes require a consent check.
- **Crypto-shredding:** `subjectKeys` gives each person their own key; `shred(id)` destroys it, which makes every copy of their data unreadable, backups included.
- **Postgres row-level security from the schema:** `rlsSql`, `withTenant`, `rlsDoctor`.
- **Global Privacy Control** is honoured by default: `Sec-GPC: 1` refuses analytics and marketing in `ConsentManager`. `honorGpc: false` turns it off.
- **Capability diff:** `pledge audit capabilities` records what each dependency can do in `pledge-capabilities.lock.json`; `--check` fails when one gains a capability, `--diff <ref> --markdown` writes the pull-request comment.
- **VEX:** `pledge build` writes `vex.openvex.json` next to the SBOM from `security/vex.json`, and fails on a statement about a package that is not in the build.
- **seccomp:** `pledge start --sandbox` with bubblewrap now loads a seccomp filter compiled from the profile's denied syscalls.
- **No phone home:** `docs/network.md` lists every host the framework can contact, and a test fails when the source names one that is not listed.

**Breaking:** `defineAuth()` is passkeys-first. With no `providers`, sign-in is by passkey only and needs `origin`; there is no password. To keep passwords, say so: `providers: ['password']`. `ResolvedAuth.features` gains `primary` and `passwordless`.
