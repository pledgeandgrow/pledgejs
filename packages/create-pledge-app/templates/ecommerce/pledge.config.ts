import { defineConfig } from 'pledgestack';

export default defineConfig({
  rsc: true,
  tailwind: true,
  // Checkout and cart writes are rate limited. With several instances, pass a
  // shared store: rateLimit: { store: redisRateLimitStore({ client }) }.
  rateLimit: { maxTokens: 30, refillRate: 2, methods: ['POST'], allowPerProcessStore: true },
});
