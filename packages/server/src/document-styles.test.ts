/** The 404 page, the failure page and streamed pages carry their stylesheets, each once. */
import { afterEach, expect, it, vi } from 'vitest';
import { EL, get, handlerFor, testApp, type TestApp } from '../../../test/app';

const apps: TestApp[] = [];
afterEach(() => { for (const a of apps.splice(0)) a.remove(); vi.restoreAllMocks(); });

const ref = (name: string) => ({ url: `/__pledge__/client/${name}.css`, integrity: `sha384-${name}` });
const page = (...names: string[]) => ({ path: '/', hydration: 'none', scripts: [], preload: [], styles: names.map(ref), js: { raw: 0, gzip: 0, brotli: 0 } });

it.each([
  ['/', 200, ['layout']],
  ['/nowhere', 404, ['layout', 'nf']],
  ['/boom', 500, ['layout', 'ge']],
])('%s', async (path, status, names) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = testApp({
    'app/layout.tsx': `${EL}export default ({ children }) => children;`,
    'app/page.tsx': `${EL}export const dynamic = 'force-dynamic'; export default () => el('p', { children: 'home' });`,
    'app/boom/page.tsx': "export const dynamic = 'force-dynamic'; export default () => { throw new Error('x'); };",
    'app/not-found.tsx': `${EL}export default () => el('p', { children: 'nothing here' });`,
    'app/global-error.tsx': `${EL}export default () => el('p', { children: 'sorry' });`,
    '.pledge/__pledge__/route-assets.json': JSON.stringify({
      version: 1,
      pages: { 'app/page.tsx': page('layout'), 'app/boom/page.tsx': page('layout', 'ge') },
      documents: { 'app/not-found.tsx': page('layout', 'nf'), 'app/global-error.tsx': page('layout', 'ge') },
      integrity: Object.fromEntries(['layout', 'nf', 'ge'].map((n) => [ref(n).url, ref(n).integrity])),
    }),
  });
  apps.push(app);
  const res = await handlerFor(app)(get(path, { accept: 'text/html' }));
  const html = await new Response(res.body as BodyInit).text();
  expect(res.status).toBe(status);
  expect([...html.matchAll(/<link rel="stylesheet" href="([^"]+)" integrity="([^"]+)"/g)].map((m) => ({ url: m[1], integrity: m[2] }))).toEqual(names.map(ref));
  expect(html.indexOf('stylesheet')).toBeLessThan(html.indexOf('</head>'));
});
