---
"pledgestack-server": patch
---

`pledge start --verify` no longer refuses a build because `pledge report`, `pledge privacy` or `pledge report attest` wrote their documents into it after `pledge build` (`report/*.json|md|html`, `privacy-manifest.json|md`, `__pledge__/attestation.json`). Only those names and document types are skipped: a script placed beside them is still refused.
