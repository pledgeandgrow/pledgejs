---
"pledgestack": minor
---

`pledge doctor` covers the vision (ROADMAP goal 89): declared vs default capabilities (bare `net`, package defaults, broad grants), secrets (secret-looking `PUBLIC_`/`PLEDGE_PUBLIC_` variables are an error; raw `process.env` secret reads suggest `secretFromEnv()`), CSP and every `unsafe` opt-out, session mode (revocable store vs stateless/memory), installed pledgepack vs `MIN_PLEDGEPACK_VERSION`, and the shared rate-limit store in production.
