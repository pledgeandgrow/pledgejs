import { defineConfig } from 'pledgestack';

export default defineConfig({
  // Pages render with PledgeStack's own HTML renderer: they ship no
  // JavaScript and run no React on the server. Interactive parts are
  // sprouts (*.sprout.tsx), the only place React runs: in the browser.
  render: 'html',
  tailwind: true,
  // App code may use the database and env. Outbound fetch is off until you
  // grant hosts, e.g. defaultApp: ['db', 'env', 'net:api.example.com'] —
  // the egress allowlist then refuses every other host.
  capabilities: { defaultApp: ['db', 'env'] },
});
