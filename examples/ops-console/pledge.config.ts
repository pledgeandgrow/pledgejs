import { defineConfig } from 'pledgestack';

export default defineConfig({
  rsc: true,
  // The high-security profile: strict build policy (capabilities, secrets,
  // budgets are build errors), enforced CSP + Trusted Types, CSRF, rate
  // limiting, supply-chain checks; refuses every `unsafe.*` opt-out.
  security: 'strict',
  // App code may use the database and env, and write only under ./data
  // (the SQLite file). No outbound network: the egress allowlist is empty
  // unless OTEL_EXPORTER_OTLP_ENDPOINT's host is added here as net:<host>.
  capabilities: { defaultApp: ['db', 'env', 'fs:write:./data'] },
  // One instance (SQLite). With more, move rate limits to a shared store.
  rateLimit: { maxTokens: 60, refillRate: 5, methods: ['POST', 'PUT', 'PATCH', 'DELETE'], allowPerProcessStore: true },
});
