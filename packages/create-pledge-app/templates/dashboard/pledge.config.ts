import { defineConfig } from 'pledgestack';

export default defineConfig({
  rsc: true,
  tailwind: true,
  // Production rate limiting needs a shared store when you run more than one
  // instance: rateLimit: { store: redisRateLimitStore({ client }) }. A single
  // instance can opt in to the per-process store explicitly:
  rateLimit: { maxTokens: 60, refillRate: 5, methods: ['POST', 'PUT', 'PATCH', 'DELETE'], allowPerProcessStore: true },
});
