import { defineConfig } from 'pledgestack';

// The OTLP collector is the only outbound host. It usually sits on a private
// network, which the SSRF guard refuses unless named in ssrf.allowHosts.
const otlp = process.env.OTEL_EXPORTER_OTLP_ENDPOINT ? new URL(process.env.OTEL_EXPORTER_OTLP_ENDPOINT) : null;

export default defineConfig({
  rsc: true,
  // The high-security profile: strict build policy (capabilities, secrets,
  // budgets are build errors), enforced CSP + Trusted Types, CSRF, rate
  // limiting, supply-chain checks; refuses every `unsafe.*` opt-out.
  security: 'strict',
  // App code may use the database and env, and write only under ./data
  // (the SQLite file).
  capabilities: { defaultApp: ['db', 'env', 'fs:write:./data'] },
  ...(otlp ? { egress: { allow: [otlp.host], enforce: true }, ssrf: { allowHosts: [otlp.host] } } : {}),
  // One instance (SQLite). With more, move rate limits to a shared store.
  rateLimit: { maxTokens: 60, refillRate: 5, methods: ['POST', 'PUT', 'PATCH', 'DELETE'], allowPerProcessStore: true },
});
