import { defineConfig } from 'pledgestack/config';

export default defineConfig({
  // Your public address: the sitemap, feeds, canonical links and social
  // images need it.
  // siteUrl: 'https://www.your-domain.com',
  // Pages render with PledgeStack's own HTML renderer: they ship no
  // JavaScript and run no React on the server. Interactive parts are
  // sprouts (*.sprout.tsx), the only place React runs: in the browser.
  render: 'html',
  // The feed at /rss.xml, /atom.xml and /feed.json; app/feed.ts lists its items.
  feed: { title: 'PledgeBlog', description: 'Notes on building with PledgeStack.', language: 'en' },
  tailwind: true,
  // App code may use the database and env. Outbound fetch is off until you
  // grant hosts, e.g. defaultApp: ['db', 'env', 'net:api.example.com'] —
  // the egress allowlist then refuses every other host.
  capabilities: { defaultApp: ['db', 'env'] },
  // Rate limits live in this process's memory, which is right for one
  // instance. With several instances or workers, use a shared store instead:
  // rateLimit: { store: redisRateLimitStore({ client }) }. `pledge start`
  // refuses the per-process store in production unless allowed here.
  rateLimit: { maxTokens: 60, refillRate: 5, methods: ['POST', 'PUT', 'PATCH', 'DELETE'], allowPerProcessStore: true },
});
