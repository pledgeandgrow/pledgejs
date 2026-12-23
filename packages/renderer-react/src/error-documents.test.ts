/** Every way to a not-found or error page: it links each stylesheet it needs, once. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { planClientEntries } from '../../bundler-pledgepack/src/entries';
import type { ManifestV3 } from '../../bundler-pledgepack/src/manifest';
import { routeAssetsFromManifest } from '../../bundler-pledgepack/src/route-assets';
import { planStyleEntries } from '../../bundler-pledgepack/src/style-entries';
import { createNode } from '../../html/src/node';
import { get, handlerFor, testApp } from '../../../test/app';
import { injectRouteAssets, type RouteAssets } from '../../server/src/route-assets';
import { notFound } from '../../server/src/server-utils';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const c of cleanups.splice(0)) c(); vi.restoreAllMocks(); });

const g = globalThis as unknown as { __t: { el: unknown; notFound: unknown } };
const T = 'const { el, notFound } = globalThis.__t;\n';
const text = (s: string) => `${T}export default () => el('p', null, '${s}');`;
const frame = (name: string) => `${T}export default ({ children }) => el('div', { id: '${name}' }, children);`;
const DYNAMIC = "export const dynamic = 'force-dynamic';\n";
const throws = (what: string) => `${T}${DYNAMIC}export default () => { ${what} };`;

/** What runs. Its stylesheets, one per file and named after it, are in STYLED. */
const APP: Record<string, string> = {
  'app/layout.tsx': frame('root'),
  'app/page.tsx': text('home'),
  'app/not-found.tsx': text('lost'),
  'app/global-error.tsx': text('sorry'),
  'app/ghost/page.tsx': throws('notFound();'),
  'app/boom/page.tsx': throws("throw new Error('x');"),
  'app/admin/page.tsx': throws("throw Object.assign(new Error('no'), { name: 'HttpError', status: 403, toResponse: () => new Response('no', { status: 403 }) });"),
  'app/blog/layout.tsx': frame('blog'),
  'app/blog/not-found.tsx': text('no such post'),
  'app/blog/[slug]/page.tsx': throws('notFound();'),
  'app/org/[org]/layout.tsx': `${T}export default () => { notFound(); };`,
  'app/org/[org]/not-found.tsx': text('not in this organisation'),
  'app/org/[org]/page.tsx': text('org'),
  'app/shop/layout.tsx': frame('shop'),
  'app/shop/error.tsx': text('shop is closed'),
  'app/shop/page.tsx': throws("throw new Error('x');"),
};
const STYLED = Object.keys(APP);
const css = (file: string) => `${file.slice(4).replace(/\.tsx$/, '').replace(/[^a-z]+/g, '-')}.css`;

/** The asset table a build of APP makes, with an island on every page when \`hydration\` is 'islands'. */
function table(hydration: 'full' | 'islands' | 'none'): RouteAssets {
  const root = mkdtempSync(join(tmpdir(), 'pledge-errdoc-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const write = (file: string, body: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), body); };
  for (const file of STYLED) {
    write(join(dirname(file), css(file)), '');
    write(file, `import './${css(file)}';\n${file.endsWith('page.tsx') ? `import Box from '@/Box.island';\nexport const hydration = '${hydration}';\n` : ''}export default () => null;`);
  }
  write('Box.island.tsx', 'export default () => null;');
  // The alias is the bundler's; the island scan wants a relative path.
  for (const file of STYLED.filter((f) => f.endsWith('page.tsx'))) write(file, `import './${css(file)}';\nimport Box from '${'../'.repeat(file.split('/').length - 1)}Box.island';\nexport const hydration = '${hydration}';\nexport default () => Box;`);
  const plan = planClientEntries(root, 'app');
  const styles = planStyleEntries(root, 'app', plan);
  const sri = (f: string) => `sha384-${f.replace(/[^a-zA-Z0-9]/g, '')}`;
  const names = (source: string) => [...source.matchAll(/([\w-]+\.css)"/g)].map((m) => `client/${m[1]}`);
  const built = Object.fromEntries(styles.entries.map((e) => [e.id, names(styles.files[e.file])]));
  const entry = (id: string) => { const file = `client/${id.replace(/\W+/g, '_')}.js`; return { file, integrity: sri(file), css: id.startsWith('route:') ? [`client/${id.replace(/\W+/g, '_')}.css`] : [] }; };
  const entries = Object.fromEntries(plan.entries.map((e) => [e.id, entry(e.id)]));
  const manifest = {
    entries, routes: plan.pages.map((p) => ({ path: p.path, entries: p.entries, preload: [], client_assets: p.entries.flatMap((id) => entries[id].css.map((file) => ({ file, integrity: sri(file) }))) })),
  } as unknown as ManifestV3;
  const all = [...new Set(Object.values(built).flat())];
  return JSON.parse(JSON.stringify(routeAssetsFromManifest(manifest, plan, { pages: styles.pages, documents: styles.documents, css: built, integrity: Object.fromEntries(all.map((f) => [f, sri(f)])) }))) as RouteAssets;
}

const NF = ['layout.css', 'not-found.css'];
/** Way → address, status, text, stylesheets (as a set of files with what the page shows). */
const WAYS: Array<[string, string, number, string, string[]]> = [
  ['an unmatched address', '/none', 404, 'lost', NF],
  ['notFound() in a page', '/ghost', 404, 'lost', NF],
  ['an unmatched address below a nested not-found.tsx', '/blog/a/b', 404, 'no such post', ['layout.css', 'blog-layout.css', 'blog-not-found.css']],
  ['notFound() below a nested not-found.tsx', '/blog/ghost', 404, 'no such post', ['layout.css', 'blog-layout.css', 'blog-not-found.css']],
  ['notFound() in a layout', '/org/x', 404, 'lost', NF],
  ['a masked 403', '/admin', 404, 'lost', NF],
  ['global-error.tsx', '/boom', 500, 'sorry', ['layout.css', 'global-error.css']],
];

const RENDERERS = [
  ['html', 'islands', createNode], ['html', 'none', createNode],
  ['react', 'islands', createElement], ['react', 'none', createElement], ['react', 'full', createElement],
] as const;

async function ask(files: Record<string, string>, config: Record<string, unknown>, assets: RouteAssets | null, path: string, isDev = false) {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const app = testApp({ ...files, ...(assets ? { '.pledge/__pledge__/route-assets.json': JSON.stringify(assets) } : {}) }, { maskForbidden: true, rsc: true, ...config });
  cleanups.push(app.remove);
  const res = await handlerFor(app, isDev)(get(path, { accept: 'text/html' }));
  const html = await new Response(res.body as BodyInit).text();
  return { status: res.status, html, styles: [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1].replace('/__pledge__/client/', '')) };
}

describe.each(RENDERERS)('render: %s, hydration: %s', (render, hydration, el) => {
  const use = () => { g.__t = { el: render === 'html' ? (type: never, props: object | null, ...children: unknown[]) => (el as typeof createNode)(type, { ...props, ...(children.length ? { children } : {}) } as never) : el, notFound }; };

  it.each(WAYS)('%s (%s)', async (_, path, status, shows, wanted) => {
    use();
    const assets = table(hydration);
    const res = await ask(APP, { render }, assets, path);
    expect([res.status, res.html.includes(shows)], res.html).toEqual([status, true]);
    // A matched page that hydrates whole has everything in the file of its route.
    const whole = hydration === 'full' && ['/ghost', '/blog/ghost', '/org/x'].includes(path);
    if (whole) expect(res.styles).toEqual([expect.stringMatching(/^route_.*\.css$/)]);
    else expect(res.styles).toEqual(wanted);
    expect(res.html.indexOf('rel="stylesheet"')).toBeLessThan(res.html.indexOf('</head>'));
  });

  // Streamed (React with a loading.tsx) and buffered.
  it.each([false, true])('error.tsx, with a loading.tsx: %s', async (loading) => {
    use();
    const files = loading ? { ...APP, 'app/shop/loading.tsx': text('wait') } : APP;
    const res = await ask(files, { render }, table(hydration), '/shop');
    expect(new Set(res.styles).size).toBe(res.styles.length);
    // React has no error boundaries on the server: the failure is global-error.tsx's.
    if (render === 'react') expect([res.html.includes('sorry'), res.styles]).toEqual([true, ['layout.css', 'global-error.css']]);
    else expect([res.html.includes('shop is closed'), res.styles]).toEqual([true, expect.arrayContaining(['layout.css', 'shop-layout.css', 'shop-error.css'])]);
  });

  it.each([['/none', 404], ['/ghost', 404], ['/admin', 404], ['/boom', 500]])('the built-in page for %s brings its own style and links none', async (path, status) => {
    use();
    const { 'app/not-found.tsx': _nf, 'app/global-error.tsx': _ge, ...files } = APP;
    const res = await ask(files, { render }, table(hydration), path);
    expect([res.status, res.styles, res.html.includes('<style')]).toEqual([status, [], true]);
  });

  it('in a static export: a page that shows error.tsx, without a script tag', () => {
    const page = Object.entries(table(hydration).pages).find(([file]) => file === 'app/shop/page.tsx')![1];
    const once = injectRouteAssets('<html><head></head><body>closed</body></html>', page);
    expect(once.match(/rel="stylesheet"/g)).toHaveLength(page.styles.length);
    expect(injectRouteAssets(once, page)).toBe(once);
    expect(once).not.toContain('<script');
  });

  it.each(WAYS.filter(([, path]) => path !== '/boom'))('in dev, %s (%s): the one stylesheet of dev', async (_, path, status, shows) => {
    use();
    const res = await ask(APP, { render }, null, path, true);
    expect([res.status, res.html.includes(shows), res.styles]).toEqual([status, true, [expect.stringMatching(/client\.css$/)]]);
  });
});

it('a not-found.tsx alone in its folder is for that folder only, and is no page', async () => {
  g.__t = { el: (type: never, props: object | null, ...children: unknown[]) => createNode(type, { ...props, children } as never), notFound };
  const files = { 'app/page.tsx': text('home'), 'app/not-found.tsx': text('lost'), 'app/docs/not-found.tsx': text('no such chapter') };
  for (const [path, shows] of [['/none', 'lost'], ['/docs/x', 'no such chapter'], ['/docs', 'no such chapter']]) {
    const res = await ask(files, { render: 'html' }, null, path);
    expect([res.status, res.html.includes(shows)], path).toEqual([404, true]);
  }
});
