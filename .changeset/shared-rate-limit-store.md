---
"pledgestack-server": minor
"pledgestack-shared": minor
"pledgestack": minor
---

Rate limiting with a shared store (ROADMAP goal 77): `rateLimit.store` (and `rateLimitMiddleware({ store })`) accepts a `RateLimitStoreLike`; `redisRateLimitStore({ client })` implements it over a minimal `{ eval?, incr, pexpire }` Redis client (atomic Lua fixed window, `ioredisClient`/`nodeRedisClient` adapters, fails closed). `pledge start` now checks `rateLimitStorePolicy`: the per-process memory store is refused in production under `security: 'strict'` and warned about under 'standard', unless `rateLimit.allowPerProcessStore: true` (or `PLEDGE_ALLOW_PROCESS_RATE_LIMIT=1`).
