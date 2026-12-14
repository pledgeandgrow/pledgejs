---
"pledgestack": minor
"pledgestack-shared": minor
---

`pledge doctor` enforces the horizontal-scaling checklist (ROADMAP-2 goal 184): with `instances` above 1 in pledge.config (or `PLEDGE_INSTANCES`), sessions in the `memory` store, per-process rate limits, and in-process caches and jobs in app code (`createQueue()` without a backend, `memoryReplayStore()`, `memoryIdempotencyStore()`, `memoryScheduleStore()`, …) are errors and the command exits 1.
