#!/usr/bin/env node
/**
 * An app that sends no JavaScript, for real: `pledge build` with pledgepack,
 * then `pledge start`, a static export and `pledge dev`.
 *
 * - Every page links the CSS of its layouts and of what it renders, once,
 *   with the hash of the file that is served: buffered and streamed pages,
 *   islands, whole-page hydration, the 404 page, the failure page, and the
 *   CSS of a package whose address has no .css ending. With `render: 'html'`
 *   the 404 page of a post that does not exist has its styles too.
 * - A page whose layout is async, or that reads cookies, is rendered per
 *   request: the build says so and stores no copy; a static export refuses it.
 * - `pledge dev` renders pages of an app with instrumentation.ts, runs routes
 *   whose address ends in an extension, and lets server code (never the
 *   browser) read pledge.config.ts.
 *
 *   PLEDGEPACK_BINARY=… node scripts/page-styles-e2e.mjs [--keep]
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildStarter, cleanup, E2eFailure, fail, pledge, requireBuiltWorkspace, scaffoldStarter, withServer } from './starter-fixture.mjs';

const keep = process.argv.includes('--keep');
// As in a Git checkout, where both builds take the time of the last commit.
process.env.SOURCE_DATE_EPOCH ??= '1700000000';
const PORT = Number(process.env.PAGE_STYLES_E2E_PORT ?? 4196);

const layout = (css, tag) => `import '${css}';\nexport default function Layout({ children }: { children: React.ReactNode }) { return ${tag}; }`;
const FILES = {
  'app/globals.css': '@import "tailwindcss";\n.in-globals { color: rgb(1 2 3); }\n',
  'app/layout.tsx': layout('./globals.css', '<html lang="en"><body>{children}</body></html>'),
  'app/page.tsx': 'export default function Page() { return <h1 className="text-3xl">home</h1>; }',
  'app/not-found.tsx': "import './nf.css';\nexport default function NotFound() { return <p>nothing here</p>; }",
  'app/nf.css': '.in-nf { top: 1px }',
  'app/global-error.tsx': "import './ge.css';\nexport default function GlobalError() { return <p>sorry</p>; }",
  'app/ge.css': '.in-ge { top: 2px }',
  'app/shop/layout.tsx': layout('./shop.css', '<div className="in-shop">{children}</div>'),
  // As `swiper/css`: a package that names its stylesheet in `exports`.
  'node_modules/look/package.json': '{"name":"look","version":"1.0.0","exports":{".":"./index.js","./css":"./dist/look.css"}}',
  'node_modules/look/index.js': 'export {};',
  'node_modules/look/dist/look.css': '.in-look { gap: 5px }',
  'app/shop/shop.css': '.in-shop { padding: 7px }',
  'app/shop/page.tsx': "import 'look/css';\nimport { Card } from '../../components/Card';\nexport default function Page() { return <Card />; }",
  'components/Card.tsx': "import s from './card.module.css';\nexport function Card() { return <b className={s.card}>card</b>; }",
  'components/card.module.css': '.card { margin: 9px; background: url("./dot.svg") }',
  'components/dot.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><desc>${'dot '.repeat(3000)}</desc></svg>`,
  'app/isl/page.tsx': "import Box from './Box.island';\nimport { Card } from '../../components/Card';\nexport default function Page() { return <><Box /><Card /></>; }",
  'app/isl/Box.island.tsx': "'use client';\nimport './box.css';\nexport default function Box() { return <u className=\"in-box\">box</u>; }",
  'app/isl/box.css': '.in-box { left: 3px }',
  'app/full/page.tsx': "import './full.css';\nexport const hydration = 'full';\nexport default function Page() { return <h2 className=\"in-full\">full</h2>; }",
  'app/full/full.css': '.in-full { margin: 3px }',
  'app/slow/page.tsx': "export const dynamic = 'force-dynamic';\nexport default async function Page() { await new Promise((r) => setTimeout(r, 50)); return <h2>slow</h2>; }",
  'app/slow/loading.tsx': "import './load.css';\nexport default function Loading() { return <i>loading</i>; }",
  'app/slow/load.css': '.in-load { left: 4px }',
  'app/gone/page.tsx': "import { notFound } from 'pledgestack/server';\nexport const dynamic = 'force-dynamic';\nexport default function Page() { notFound(); }",
  'app/boom/page.tsx': "export const dynamic = 'force-dynamic';\nexport default function Page(): never { throw new Error('boom'); }",
  'app/member/layout.tsx': "import { cookies } from 'pledgestack/server';\nexport default async function Layout({ children }: { children: React.ReactNode }) { const c = await cookies(); return <div><nav>menu of {c.who ?? 'nobody'}</nav>{children}</div>; }",
  'app/member/page.tsx': 'export default function Page() { return <h1>plain</h1>; }',
  'app/member/[id]/page.tsx': "export const generateStaticParams = async () => [{ id: 'one' }];\nexport default function Page({ params }: { params: { id: string } }) { return <h1>member {params.id}</h1>; }",
  'app/quiet/page.tsx': "import { cookies } from 'pledgestack/server';\nfunction who() { try { return (cookies() as unknown as Record<string, string>).who ?? 'nobody'; } catch { return 'signed out'; } }\nexport default function Page() { return <h1>quiet {who()}</h1>; }",
  'app/instrumentation.ts': "export function register() { (globalThis as { registered?: boolean }).registered = true; }",
  'app/api/health/route.ts': 'export function GET() { return Response.json({ ok: true }); }',
  'app/api/openapi.json/route.ts': "import config from '../../../pledge.config';\nexport function GET() { return Response.json({ openapi: '3.1.0', render: config.hydration, registered: (globalThis as { registered?: boolean }).registered === true }); }",
  'app/files/[name]/route.ts': "export function GET() { return new Response('a file'); }",
};
// `pledgestack/config`: a route imports the file, and the CLI must not come along.
const CONFIG = (extra = '') => `import { defineConfig } from 'pledgestack/config';
export default defineConfig({ rsc: true, tailwind: true, hydration: 'islands', capabilities: { defaultApp: ['db', 'env'] }, rateLimit: false${extra} });
`;
/** Page → status, marks its CSS must have, marks it must not have. */
const EXPECT = {
  '/': [200, ['.in-globals', '.text-3xl{'], ['.in-shop', '.in-ge']],
  '/shop': [200, ['.in-globals', '.in-shop', 'margin:9px', '.in-look'], ['.in-full']],
  '/isl': [200, ['.in-globals', '.in-box', 'margin:9px'], ['.in-shop']],
  '/full': [200, ['.in-globals', '.in-full'], ['.in-shop']],
  '/slow': [200, ['.in-globals', '.in-load'], ['.in-shop']],
  '/gone': [404, ['.in-globals', '.in-nf'], []],
  '/no/such/page': [404, ['.in-globals', '.in-nf'], ['.in-shop']],
  '/boom': [500, ['.in-globals', '.in-ge'], []],
};

/** The stylesheets a page links, in order; `read(url)` gives the file. */
async function checkStyles(where, html, wanted, unwanted, read) {
  const links = [...html.matchAll(/<link rel="stylesheet"[^>]*>/g)].map((m) => ({ url: /href="([^"]+)"/.exec(m[0])[1], sri: /integrity="([^"]+)"/.exec(m[0])?.[1] }));
  if (new Set(links.map((l) => l.url)).size !== links.length) fail(`${where} links a stylesheet twice: ${links.map((l) => l.url).join(', ')}`);
  let css = '';
  for (const { url, sri } of links) {
    const bytes = await read(url);
    if (!bytes) fail(`${where} links ${url}, which is not served`);
    if (sri !== `sha384-${createHash('sha384').update(bytes).digest('base64')}`) fail(`${where}: the integrity of ${url} is not that of the file`);
    css += `${bytes}\n`;
  }
  for (const mark of wanted) if (css.split(mark).length !== 2) fail(`${where}: "${mark}" is in its CSS ${css.split(mark).length - 1} times, expected once (${links.map((l) => l.url).join(', ') || 'no stylesheet'})`);
  for (const mark of unwanted) if (css.includes(mark)) fail(`${where} has CSS of another page: "${mark}"`);
  const [outer, inner] = [css.indexOf(wanted[0]), css.indexOf(wanted[1])];
  if (wanted[1].startsWith('.in-') && inner < outer) fail(`${where}: the root layout's CSS comes after the page's`);
  return css;
}

let dir;
let blog;
let exitCode = 1;
try {
  requireBuiltWorkspace();
  dir = await scaffoldStarter('default');
  for (const d of ['app', 'components', 'content', 'lib', 'public', 'tests']) rmSync(join(dir, d), { recursive: true, force: true });
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  writeFileSync(join(dir, 'pledge.config.ts'), CONFIG());

  const get = async (base, path) => {
    const res = await fetch(base + path, { headers: { accept: path.includes('.') ? '*/*' : 'text/html' } });
    return { status: res.status, type: res.headers.get('content-type') ?? '', bytes: Buffer.from(await res.arrayBuffer()) };
  };

  const buildLog = await buildStarter(dir);
  for (const line of ['/member (app/member/layout.tsx is async)', '/member/:id (app/member/layout.tsx is async)', '/quiet (it reads the request']) {
    if (!buildLog.includes(`Per request: ${line}`)) fail(`the build does not list "Per request: ${line}"`);
  }
  for (const f of ['member.html', 'member/one.html', 'quiet.html']) if (existsSync(join(dir, '.pledge', f)) || existsSync(join(dir, '.pledge/static', f))) fail(`${f} was stored, for every visitor`);
  if (!existsSync(join(dir, '.pledge/shop.html'))) fail('/shop, the same for everyone, was not prerendered');
  await withServer(dir, PORT, { NODE_ENV: 'production' }, async (base) => {
    for (const who of ['ann', 'bob']) {
      for (const [path, text] of [['/member', `menu of`], ['/member/one', 'menu of'], ['/quiet', 'quiet']]) {
        const html = await (await fetch(base + path, { headers: { accept: 'text/html', cookie: `who=${who}` } })).text();
        if (!html.replace(/<!--.*?-->/g, '').includes(`${text} ${who}`)) fail(`GET ${path} as ${who} is not that visitor's page`);
      }
    }
    const read = async (url) => { const r = await get(base, url); return r.status === 200 ? r.bytes : null; };
    for (const [path, [status, wanted, unwanted]] of Object.entries(EXPECT)) {
      const res = await get(base, path);
      if (res.status !== status) fail(`GET ${path}: ${res.status}, expected ${status}`);
      const css = await checkStyles(`GET ${path}`, String(res.bytes), wanted, unwanted, read);
      if (path === '/shop') {
        const image = /url\("?(\.\/dot[^")]+)/.exec(css)?.[1];
        const dot = image && await get(base, new URL(image, 'http://x/__pledge__/client/').pathname);
        if (dot?.status !== 200) fail(`the image named in the CSS of /shop is not served (${image})`);
        const name = /class="([^"]*card[^"]*)"/.exec(String(res.bytes))?.[1];
        if (!name || !css.includes(`.${name}`)) fail(`/shop has the class ${name}, its CSS does not`);
      }
    }
  });
  if (pledge(dir, ['verify'], { NODE_ENV: 'production' }).status !== 0) fail('pledge verify: a second build of the same sources differs');
  console.log('page-styles-e2e: pledge start links the right CSS on every page, 404 and 500 included');

  writeFileSync(join(dir, 'pledge.config.ts'), CONFIG(", output: 'export'"));
  for (const f of ['app/slow', 'app/gone', 'app/boom', 'app/api', 'app/files']) rmSync(join(dir, f), { recursive: true, force: true });
  rmSync(join(dir, '.pledge'), { recursive: true, force: true });
  const refused = pledge(dir, ['build'], { NODE_ENV: 'production' });
  if (refused.status === 0 || !`${refused.stdout}${refused.stderr}`.includes('app/member/page.tsx or its layout (app/layout.tsx, app/member/layout.tsx) reads the request')) {
    fail(`a static export of pages that read cookies: exit ${refused.status}, without naming the page and its layout`);
  }
  // Without a request to read, an async layout is awaited and exported.
  rmSync(join(dir, 'app/quiet'), { recursive: true, force: true });
  writeFileSync(join(dir, 'app/member/layout.tsx'), 'export default async function Layout({ children }: { children: React.ReactNode }) { await null; return <div>awaited {children}</div>; }');
  rmSync(join(dir, '.pledge'), { recursive: true, force: true });
  await buildStarter(dir);
  if (!readFileSync(join(dir, '.pledge/member/one.html'), 'utf8').includes('awaited')) fail('the export has no page with the async layout');
  for (const [path, file] of [['/', 'index.html'], ['/shop', 'shop.html']]) {
    const candidates = [file, file.replace('.html', '/index.html')].map((f) => join(dir, '.pledge', f));
    const html = candidates.map((f) => { try { return readFileSync(f, 'utf8'); } catch { return null; } }).find(Boolean);
    if (!html) fail(`the export has no ${file}`);
    await checkStyles(`exported ${file}`, html, ...EXPECT[path].slice(1), (url) => {
      try { return readFileSync(join(dir, '.pledge', url.replace('/__pledge__/client/', 'client/'))); } catch { return null; }
    });
  }
  console.log('page-styles-e2e: the static export too');

  writeFileSync(join(dir, 'pledge.config.ts'), CONFIG());
  for (const f of Object.keys(FILES)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), FILES[f]); }
  rmSync(join(dir, '.pledge'), { recursive: true, force: true });
  await withServer(dir, PORT + 1, { NODE_ENV: 'development' }, async (base) => {
    for (const path of ['/', '/shop', '/isl', '/full']) {
      const res = await get(base, path);
      if (res.status !== 200) fail(`pledge dev, GET ${path}: ${res.status} ${String(res.bytes).slice(0, 300)}`);
    }
    const api = await get(base, '/api/openapi.json');
    if (api.status !== 200 || !String(api.bytes).includes('"render":"islands"')) fail(`pledge dev, a route that ends in .json and reads pledge.config.ts: ${api.status} ${String(api.bytes).slice(0, 300)}`);
    if (!String(api.bytes).includes('"registered":true')) fail('pledge dev did not run instrumentation.ts');
    const file = await get(base, '/files/x.png');
    if (String(file.bytes) !== 'a file') fail(`pledge dev, GET /files/x.png: ${file.status}`);
    if ((await get(base, '/missing.png')).status !== 404) fail('pledge dev: a missing file is not a 404');
    for (const path of ['/pledge.config.ts', '/pledge.config', '/app/api/health/route.ts']) {
      const res = await get(base, path);
      if (res.status < 400 || String(res.bytes).includes('defineConfig')) fail(`pledge dev sent ${path} to the browser (${res.status})`);
    }
  }, { command: 'dev' });
  console.log('page-styles-e2e: pledge dev serves pages, routes with an extension and keeps the config private');

  blog = await scaffoldStarter('blog');
  await buildStarter(blog);
  await withServer(blog, PORT + 2, { NODE_ENV: 'production' }, async (base) => {
    const linked = async (path) => {
      const res = await get(base, path);
      if (res.status !== 404) fail(`blog, GET ${path}: ${res.status}, expected 404`);
      return [...String(res.bytes).matchAll(/<link rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
    };
    const unmatched = await linked('/no/such/page');
    const ghost = await linked('/blog/ghost');
    if (unmatched.length === 0 || new Set(ghost).size !== ghost.length || unmatched.some((url) => !ghost.includes(url))) {
      fail(`render: 'html', the 404 page of a missing post links ${ghost.join(', ') || 'no stylesheet'}, that of an unknown address ${unmatched.join(', ') || 'none'}`);
    }
  });
  console.log("page-styles-e2e: render: 'html', a page that calls notFound() has its styles");

  console.log('\npage-styles-e2e: OK');
  exitCode = 0;
} catch (e) {
  console.error(`\npage-styles-e2e: FAIL — ${e instanceof E2eFailure ? e.message : e?.stack ?? e}`);
} finally {
  if (dir) cleanup(dir, keep);
  if (blog) cleanup(blog, keep);
}
process.exit(exitCode);
