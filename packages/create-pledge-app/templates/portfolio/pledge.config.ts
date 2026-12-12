import { defineConfig } from 'pledgestack';

export default defineConfig({
  rsc: true,
  tailwind: true,
  // App code may use the database and env. Outbound fetch is off until you
  // grant hosts, e.g. defaultApp: ['db', 'env', 'net:api.example.com'] —
  // the egress allowlist then refuses every other host.
  capabilities: { defaultApp: ['db', 'env'] },
});
