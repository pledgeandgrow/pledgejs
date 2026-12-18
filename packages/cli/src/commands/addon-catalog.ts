/**
 * The add-on catalog: every `pledgestack/<subpath>` an app can import, and
 * the `pledge add` generators. Add-ons ship inside the `pledgestack`
 * package (only three packages are published), so there is nothing to
 * install: `pledge add list` says what exists and how to import it.
 *
 * A test keeps this list equal to the package's `exports`, so a new subpath
 * cannot ship without an entry.
 */

export type AddonCategory = 'Pages and rendering' | 'Content sites' | 'App building blocks' | 'Security and privacy' | 'Deploy' | 'Developer tools';

export interface Addon {
  /** `pledgestack/<subpath>`. */
  subpath: string;
  category: AddonCategory;
  summary: string;
  /** Not yet covered by the stability promise. */
  experimental?: boolean;
}

export const ADDONS: readonly Addon[] = [
  { subpath: 'server', category: 'Pages and rendering', summary: 'Node and edge server runtime: request handling, caching, revalidation (revalidatePath, revalidateTag).' },
  { subpath: 'html', category: 'Pages and rendering', summary: 'TSX pages and layouts rendered to HTML with no React on the server.' },
  { subpath: 'sprout', category: 'Pages and rendering', summary: 'Sprouts: the interactive React islands inside html pages.' },
  { subpath: 'client', category: 'Pages and rendering', summary: 'Client hydration and navigation runtime.' },
  { subpath: 'state', category: 'Pages and rendering', summary: 'Client state: stores, URL state, cross-tab sync, optimistic updates.' },
  { subpath: 'seo', category: 'Content sites', summary: 'Meta tags, Open Graph and Twitter cards, JSON-LD structured data.' },
  { subpath: 'sitemap', category: 'Content sites', summary: 'sitemap.xml and robots.txt from the app\'s page routes at build time.' },
  { subpath: 'og', category: 'Content sites', summary: 'Open Graph images from JSX (SVG, rasterized to PNG with sharp).' },
  { subpath: 'image', category: 'Content sites', summary: 'Responsive <Image>: srcset, AVIF/WebP, blur placeholders; prerendered in static exports.' },
  { subpath: 'font', category: 'Content sites', summary: 'Self-hosted fonts: subsetting, preloading, font-display swap.' },
  { subpath: 'content', category: 'Content sites', summary: 'Typed content collections from Markdown/MDX with validated front matter.', experimental: true },
  { subpath: 'mdx', category: 'Content sites', summary: 'MDX pages through the pledgepack MDX transform, with remark/rehype plugins.', experimental: true },
  { subpath: 'kit', category: 'App building blocks', summary: 'One schema for database, forms, API and URLs; permissions, audit log, uploads, webhooks, jobs, email, multi-tenancy.' },
  { subpath: 'kit/react', category: 'App building blocks', summary: '<Form>, <DataTable>, <Can> and useQuery for React sprouts.' },
  { subpath: 'kit/chart', category: 'App building blocks', summary: 'Accessible server-rendered SVG charts for dashboards.' },
  { subpath: 'kit/guard-fields', category: 'App building blocks', summary: 'The hardened-form guard of a plain HTML <form>, as a sprout without React.' },
  { subpath: 'ui', category: 'App building blocks', summary: 'Accessible server-rendered components with no client JS (styles: pledgestack/ui.css).' },
  { subpath: 'api', category: 'App building blocks', summary: 'API routes: versioning, validation, OpenAPI, uploads, cron, job queue, middleware.' },
  { subpath: 'ws', category: 'App building blocks', summary: 'WebSocket routes.' },
  { subpath: 'a11y', category: 'App building blocks', summary: 'Accessibility: audits, focus management, keyboard navigation, RTL, translations.' },
  { subpath: 'auth', category: 'Security and privacy', summary: 'Revocable sessions, OAuth, WebAuthn, TOTP, SAML, roles and attribute-based access.' },
  { subpath: 'privacy', category: 'Security and privacy', summary: 'GDPR/CCPA helpers: PII redaction, encryption, consent management.' },
  { subpath: 'secret', category: 'Security and privacy', summary: 'Secret<T>: never stringified, serialized or logged; importing it from client code fails the build.' },
  { subpath: 'adapters', category: 'Deploy', summary: 'Edge and serverless entry points: Cloudflare Workers, Vercel Edge, Deno Deploy, AWS Lambda, Netlify.' },
  { subpath: 'overlay', category: 'Developer tools', summary: 'Error overlay and devtools: structured errors, route inspector, cache viewer.' },
  { subpath: 'eslint-plugin', category: 'Developer tools', summary: 'ESLint rules for PledgeStack conventions.' },
];

/** `exports` keys that are not add-ons (the package root, markers, runtimes, assets). */
export const NON_ADDON_EXPORTS: ReadonlySet<string> = new Set([
  '.',
  './config',
  './server-only',
  './html/jsx-runtime',
  './html/jsx-dev-runtime',
  './ui.css',
  './package.json',
]);

/** The `pledge add` generators. */
export const GENERATORS: readonly { usage: string; summary: string }[] = [
  { usage: 'pledge add resource <name> [field:type…]', summary: 'Schema, migration, list/detail/new/edit pages, actions, API routes, permissions and tests.' },
  { usage: 'pledge add auth', summary: 'Auth presets, a users table, a hardened login form, logout and session lookup.' },
  { usage: 'pledge add payments [stripe|generic]', summary: 'A provider-agnostic checkout action, Money totals and a verified webhook.' },
];

const ORDER: AddonCategory[] = ['Pages and rendering', 'Content sites', 'App building blocks', 'Security and privacy', 'Deploy', 'Developer tools'];

/** The catalog as terminal text. */
export function formatAddonCatalog(addons: readonly Addon[] = ADDONS): string {
  const width = Math.max(...addons.map((a) => `pledgestack/${a.subpath}`.length));
  const lines: string[] = ['', '  Add-ons ship inside pledgestack: import them, nothing to install.', ''];
  for (const category of ORDER) {
    const inCat = addons.filter((a) => a.category === category);
    if (!inCat.length) continue;
    lines.push(`  ${category}`);
    for (const a of inCat) {
      lines.push(`    ${`pledgestack/${a.subpath}`.padEnd(width)}  ${a.summary}${a.experimental ? ' (experimental)' : ''}`);
    }
    lines.push('');
  }
  lines.push('  Generators');
  for (const g of GENERATORS) lines.push(`    ${g.usage}`, `      ${g.summary}`);
  lines.push('');
  return lines.join('\n');
}
