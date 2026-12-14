---
"pledgestack-shared": minor
"pledgestack-server": minor
"pledgestack": minor
---

Privacy by default (ROADMAP goals 56, 57, 62):

- `pledge build` scans the client output (HTML/CSS/JS) and warns for every external origin the browser would contact (`findExternalOrigins`, `scanBuildForExternalOrigins`); the default CSP keeps every directive on `'self'`.
- Identifying headers (`X-Powered-By`, `Server`, `X-AspNet-Version`, `X-Runtime`, `X-Generator`, `X-PledgeStack-*`, …) are stripped from every response, even with `securityHeaders: false` (`stripIdentifyingHeaders`). The OG image route no longer sends `X-PledgeStack-OG-Renderer`.
- New `onionLocation` config (validated v3 `.onion` URL): HTML responses over HTTPS carry `Onion-Location` for the same path.
- New config keys `logging.ip`, `sandbox` and `unsafe.fullIpLogging` (used by the minimal-logging and Linux-sandbox features).
