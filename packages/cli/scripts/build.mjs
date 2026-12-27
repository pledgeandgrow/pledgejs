import { build } from 'esbuild';
import { rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { finalizeTypes } from './finalize-types.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const srcDir = join(__dirname, '..', 'src');
const outDir = join(__dirname, '..', 'dist');

const entryPoints = [
  { in: join(srcDir, 'bin.ts'), out: 'bin' },
  { in: join(srcDir, 'index.ts'), out: 'index' },
  // Copied into the function that `pledge deploy --target vercel` makes.
  { in: join(srcDir, 'vercel-function.ts'), out: 'vercel-function' },
  { in: join(srcDir, 'server.ts'), out: 'server' },
  { in: join(srcDir, 'client.ts'), out: 'client' },
  { in: join(srcDir, 'auth.ts'), out: 'auth' },
  { in: join(srcDir, 'state.ts'), out: 'state' },
  { in: join(srcDir, 'api.ts'), out: 'api' },
  { in: join(srcDir, 'a11y.ts'), out: 'a11y' },
  { in: join(srcDir, 'overlay.ts'), out: 'overlay' },
  { in: join(srcDir, 'seo.ts'), out: 'seo' },
  { in: join(srcDir, 'image.ts'), out: 'image' },
  { in: join(srcDir, 'font.ts'), out: 'font' },
  { in: join(srcDir, 'og.ts'), out: 'og' },
  { in: join(srcDir, 'sitemap.ts'), out: 'sitemap' },
  { in: join(srcDir, 'ws.ts'), out: 'ws' },
  { in: join(srcDir, 'adapters.ts'), out: 'adapters' },
  { in: join(srcDir, 'privacy.ts'), out: 'privacy' },
  { in: join(srcDir, 'server-only.ts'), out: 'server-only' },
  { in: join(srcDir, 'config.ts'), out: 'config' },
  { in: join(srcDir, 'html.ts'), out: 'html' },
  { in: join(srcDir, 'sprout.ts'), out: 'sprout' },
  { in: join(srcDir, 'html-jsx-runtime.ts'), out: 'html-jsx-runtime' },
  { in: join(srcDir, 'html-jsx-dev-runtime.ts'), out: 'html-jsx-dev-runtime' },
  // Add-ons that apps import directly. They ship inside this package only:
  // the workspace packages behind them are private (never published).
  { in: join(srcDir, 'kit.ts'), out: 'kit' },
  { in: join(srcDir, 'kit-react.ts'), out: 'kit-react' },
  { in: join(srcDir, 'kit-chart.ts'), out: 'kit-chart' },
  { in: join(srcDir, 'kit-guard-fields.ts'), out: 'kit-guard-fields' },
  { in: join(srcDir, 'secret.ts'), out: 'secret' },
  { in: join(srcDir, 'ui.ts'), out: 'ui' },
  { in: join(srcDir, 'mdx.ts'), out: 'mdx' },
  { in: join(srcDir, 'content.ts'), out: 'content' },
  { in: join(srcDir, 'eslint-plugin.ts'), out: 'eslint-plugin' },
];

const commonOptions = {
  bundle: true,
  format: 'esm',
  target: 'node20',
  platform: 'node',
  // Enable source maps for production debugging — previously disabled, making
  // CLI stack traces un-actionable in published npm installs.
  sourcemap: true,
  jsx: 'automatic',
  jsxImportSource: 'react',
  external: [
    'react',
    'react-dom',
    'react/jsx-runtime',
    'react-dom/client',
    // Peers of pledgestack/eslint-plugin, present in any app that lints.
    'eslint',
    'typescript-eslint',
    'ioredis',
    'react-server-dom-webpack',
    'esbuild',
    // Loaded lazily by the vite bundler adapter (`await import('vite')`), from
    // the app (its peer dependency). Bundled, its static `esbuild` imports
    // would make the CLI fail to start without esbuild (goal 109).
    'vite',
    'jiti',
    'tailwindcss',
    '@tailwindcss/postcss',
    'postcss',
    'autoprefixer',
    'lightningcss',
    'pledgepack',
    // Optional database adapters (dynamically imported)
    'drizzle-orm/node-postgres',
    'drizzle-orm/mysql2',
    'drizzle-orm/better-sqlite3',
    'pg',
    'mysql2/promise',
    'better-sqlite3',
    'kysely',
    // Optional remote cache backends (dynamically imported)
    'redis',
    '@aws-sdk/client-s3',
    // macOS-only native optional dependency of the inlined Vite/Rollup
    // watcher (loaded with a guarded import); esbuild cannot bundle its
    // .node binary, and installs on other platforms do not have it.
    'fsevents',
  ],
  alias: {
    // The src directory so subpaths resolve too: pledgestack-shared/safe-html -> src/safe-html.ts.
    'pledgestack-shared': join(__dirname, '..', '..', 'shared', 'src'),
    'pledgestack-core': join(__dirname, '..', '..', 'core', 'src', 'index.ts'),
    'pledgestack-server': join(__dirname, '..', '..', 'server', 'src', 'index.ts'),
    // The src directory so subpaths resolve too: pledgestack-client/sprouts → src/sprouts.ts.
    'pledgestack-client': join(__dirname, '..', '..', 'client', 'src'),
    'pledgestack-auth': join(__dirname, '..', '..', 'auth', 'src', 'index.ts'),
    'pledgestack-state': join(__dirname, '..', '..', 'state', 'src', 'index.ts'),
    'pledgestack-api': join(__dirname, '..', '..', 'api', 'src'),
    'pledgestack-a11y': join(__dirname, '..', '..', 'a11y', 'src', 'index.ts'),
    'pledgestack-overlay': join(__dirname, '..', '..', 'overlay', 'src', 'index.ts'),
    'pledgestack-seo': join(__dirname, '..', '..', 'seo', 'src', 'index.ts'),
    'pledgestack-image': join(__dirname, '..', '..', 'image', 'src', 'index.ts'),
    'pledgestack-font': join(__dirname, '..', '..', 'font', 'src', 'index.ts'),
    'pledgestack-og': join(__dirname, '..', '..', 'og', 'src', 'index.ts'),
    'pledgestack-sitemap': join(__dirname, '..', '..', 'sitemap', 'src', 'index.ts'),
    'pledgestack-rss': join(__dirname, '..', '..', 'rss', 'src', 'index.ts'),
    'pledgestack-ws': join(__dirname, '..', '..', 'ws', 'src', 'index.ts'),
    'pledgestack-adapters': join(__dirname, '..', '..', 'adapters', 'src', 'index.ts'),
    'pledgestack-privacy': join(__dirname, '..', '..', 'privacy', 'src', 'index.ts'),
    // Renderer adapters — inlined (src/renderers.ts imports them for
    // side-effect registration) so user apps don't need unpublished
    // `pledgestack-renderer-*` packages installed.
    'pledgestack-renderer-react': join(__dirname, '..', '..', 'renderer-react', 'src', 'index.ts'),
    // The src directory (not index.ts) so subpaths resolve too: pledgestack-html/adapter → src/adapter.ts.
    'pledgestack-html': join(__dirname, '..', '..', 'html', 'src'),
    // Bundler adapters — inlined so they work without separate npm packages
    'pledgestack-bundler-pledgepack': join(__dirname, '..', '..', 'bundler-pledgepack', 'src', 'index.ts'),
    'pledgestack-bundler-vite': join(__dirname, '..', '..', 'bundler-vite', 'src', 'index.ts'),
    // Directories, so subpaths resolve: @pledgestack/kit/react -> src/react.tsx.
    '@pledgestack/kit': join(__dirname, '..', '..', 'kit', 'src'),
    '@pledgestack/secret': join(__dirname, '..', '..', 'secret', 'src', 'index.ts'),
    '@pledgestack/ui': join(__dirname, '..', '..', 'ui', 'src', 'index.ts'),
    'pledgestack-mdx': join(__dirname, '..', '..', 'mdx', 'src', 'index.ts'),
    'pledgestack-content': join(__dirname, '..', '..', 'content', 'src', 'index.ts'),
    'pledgestack-eslint-plugin': join(__dirname, '..', '..', 'eslint-plugin-pledge', 'src', 'index.ts'),
  },
};

async function main() {
  // Clean dist
  await rm(outDir, { recursive: true, force: true });

  const { execSync } = await import('node:child_process');
  // Workspace packages are bundled from source via the aliases below, so their own
  // dist builds are NOT needed here. `pnpm build:packages` builds every public library
  // package (in dependency order) before this one, for publishing.

  // Bundle JS with esbuild (bundles from source via aliases)
  await build({
    ...commonOptions,
    entryPoints: entryPoints.map((e) => e.in),
    outdir: outDir,
    entryNames: '[name]',
  });

  // Generate type declarations (best-effort)
  try {
    execSync('tsc -p tsconfig.emit.json', {
      cwd: join(__dirname, '..'),
      stdio: 'inherit',
    });
  } catch {
    console.warn('Type declaration generation had errors — dist JS is still valid.');
  }

  // Make the declarations consumable: relative workspace imports + entry .d.ts files.
  finalizeTypes(outDir, entryPoints.map((e) => e.out));

  // pledgestack/ui.css: the stylesheet the ui components' classes come from.
  const { copyFile } = await import('node:fs/promises');
  await copyFile(join(__dirname, '..', '..', 'ui', 'ui.css'), join(outDir, 'ui.css'));

  console.log('Build complete.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
