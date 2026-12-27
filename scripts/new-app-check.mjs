#!/usr/bin/env node
/**
 * What a new user gets: pack both packages, scaffold an app outside this
 * repository, install the packages in it, then check it in `pledge dev` and
 * in a production build.
 *
 *   node scripts/new-app-check.mjs [--template dashboard | --all] [--keep]
 *
 * Needs built packages (`pnpm build:packages`). PLEDGEPACK_BINARY picks an
 * unreleased pledgepack; until the version pledgestack asks for is on npm,
 * PLEDGEPACK_RANGE=^0.5.0 makes npm install another one next to it. Each check exists because it was once broken in a
 * published version while every unit test passed.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingPages } from './app-pages.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
const TEMPLATES = readdirSync(join(ROOT, 'packages/create-pledge-app/templates')).filter((t) => !t.startsWith('.'));
const template = arg('--template', 'dashboard');
if (process.argv.includes('--all')) {
  // One after the other, each in its own process: a failure does not hide the next.
  const failed = TEMPLATES.filter((t) => {
    const rest = process.argv.slice(2).filter((a) => a !== '--all');
    return spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--template', t, ...rest], { stdio: 'inherit' }).status !== 0;
  });
  console.log(failed.length === 0 ? `\n✓ all ${TEMPLATES.length} starters` : `\n✗ ${failed.length} of ${TEMPLATES.length} starters failed: ${failed.join(', ')}`);
  process.exit(failed.length === 0 ? 0 : 1);
}
if (!TEMPLATES.includes(template)) {
  console.error(`No starter called "${template}". There are: ${TEMPLATES.join(', ')}`);
  process.exit(1);
}
/** The blog renders its own HTML: its pages have no React, so no hooks and no React components. */
const htmlStarter = template === 'blog';
/** Starters whose layout reads the signed-in user: their pages cannot run in the browser, only sprouts do. */
const serverLayout = ['admin', 'dashboard', 'ecommerce', 'portal'].includes(template);
const work = mkdtempSync(join(tmpdir(), 'pledge-new-app-'));
const app = join(work, 'app');
const shell = process.platform === 'win32';
// This repository's copy, to make and read test images: loading the app's own
// would keep its files open, so Windows could not delete the folder.
const sharp = createRequire(join(ROOT, 'packages/server/package.json'))('sharp');
const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok || !detail ? '' : ` — ${detail}`}`);
  if (!ok) failures.push(name);
};
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, shell, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64e6 });

const freePort = () =>
  new Promise((done, fail) => {
    const s = createServer().once('error', fail).listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

/** Runs `pledge <mode>`, calls `use(base URL)`, then stops it. */
async function withServer(mode, use, ready = '/check') {
  const port = await freePort();
  const child = spawn(process.execPath, [join(app, 'node_modules/pledgestack/dist/bin.js'), mode, '--port', String(port)], {
    cwd: app,
    detached: !shell,
    env: { ...process.env, PORT: String(port), NODE_ENV: mode === 'start' ? 'production' : 'development', PLEDGE_SECRET: 'new-app-check-'.repeat(4), PLEDGE_SESSION_SECRET: 'new-app-session-'.repeat(4) },
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const base = `http://localhost:${port}`;
  try {
    const until = Date.now() + 60_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`pledge ${mode} exited with ${child.exitCode}\n${log.slice(-2000)}`);
      const up = await fetch(base + ready, { signal: AbortSignal.timeout(10_000) }).then((r) => r.status < 500, () => false);
      if (up) break;
      if (Date.now() > until) throw new Error(`pledge ${mode} did not answer in 60 s\n${log.slice(-2000)}`);
      await new Promise((r) => setTimeout(r, 300));
    }
    const before = failures.length;
    await use(base).catch((err) => { failures.push(`pledge ${mode} stopped answering`); console.error(err); });
    if (failures.length > before) console.error(`\nWhat pledge ${mode} printed:\n${log.slice(-4000)}`);
  } finally {
    if (child.exitCode !== null) {
      failures.push(`pledge ${mode} stopped by itself`);
      console.error(`pledge ${mode} exited with ${child.exitCode}\n${log.slice(-4000)}`);
    } else {
      const stopped = new Promise((done) => child.once('exit', done));
      // taskkill gives up when a process of the group ends at that moment.
      if (!shell) process.kill(-child.pid, 'SIGKILL');
      else if (spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' }).status !== 0) child.kill();
      await stopped;
    }
  }
}

/** The CSS a page brings: its stylesheets, and what is written in the page. */
async function pageCss(base, html) {
  let css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('');
  for (const [link] of html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)) {
    const res = await fetch(new URL(/href="([^"]+)"/.exec(link)[1], base));
    const text = await res.text();
    const pinned = /integrity="sha384-([^"]+)"/.exec(link)?.[1];
    check('the browser accepts the stylesheet', res.ok && (!pinned || createHash('sha384').update(text).digest('base64') === pinned));
    css += text;
  }
  return css;
}

/**
 * The pages of each starter in production, right after `create`: nobody is
 * signed in, there are no sample rows, and the demo is off.
 */
const PRODUCTION = {
  default: { '/': 200, '/features': 200, '/blog': 200, '/blog/hello-pledgestack': 200, '/api/health': 200 },
  blog: { '/': 200, '/blog': 200, '/blog/hello-pledgestack': 200 },
  api: { '/': 200, '/api/items': 200, '/api/openapi': 200 },
  saas: { '/': 200, '/api/session': 200 },
  portfolio: { '/': 200 },
  dashboard: { '/': 401, '/orders': 401, '/orders/new': 401, '/audit': 401 },
  ecommerce: { '/': 200, '/?category=home': 200, '/cart': 200, '/orders': 200, '/products/desk-lamp': 404, '/admin/orders': 403, '/admin/products': 403, '/admin/products/new': 403 },
  portal: { '/': 401, '/projects': 401, '/team': 401, '/accept-invite': 200, '/dev-inbox': 404 },
  admin: { '/': 401, '/users': 401, '/roles': 401, '/tenants': 401, '/audit': 401, '/jobs': 401, '/settings': 401, '/dev/emails': 404 },
};

async function checkProduction(base) {
  if (!PRODUCTION[template]) return check('this check knows the pages of the starter', false, `add ${template} to PRODUCTION`);
  const demo = { cookie: 'demo_role=admin; demo_tenant=acme' };
  for (const [path, status] of Object.entries(PRODUCTION[template])) {
    const res = await fetch(new URL(path, base), { headers: demo, redirect: 'manual' });
    const text = await res.text();
    const page = /html/.test(res.headers.get('content-type'));
    check(`${path} answers ${status}`, res.status === status && (status !== 200 || !page || /<h1[\s>]/.test(text)) && !/api\/demo-session/.test(text), `status ${res.status}`);
  }
  const send = (path, type, body) => fetch(new URL(path, base), { method: 'POST', redirect: 'manual', headers: { ...demo, origin: base, 'content-type': type }, body });
  if (existsSync(join(app, 'app/api/demo-session'))) {
    check('the demo switch is off', (await send('/api/demo-session', 'application/x-www-form-urlencoded', 'role=admin')).status === 404);
  }
  if (template === 'saas') check('the demo sign-in is off', (await send('/api/session', 'application/json', '{"userId":"someone"}')).status === 404);
}

/** The starter as it comes, before a page with browser code is added to it. */
async function checkStarter(base) {
  // A 404 page everyone gets: some starters show nothing else without sign-in.
  const res = await fetch(new URL('/no-such-page', base));
  const page = await res.text();
  check('an unknown address answers 404, in the frame of the app', res.status === 404 && page.includes('class="skip-link"'), `status ${res.status}`);
  await checkProduction(base);
  check('the starter is styled', /\.skip-link\s*\{/.test(await pageCss(base, page)), 'no CSS for .skip-link');
  // The same page, asked for by a page that calls notFound().
  if (['blog', 'default'].includes(template)) {
    const post = await fetch(new URL('/blog/no-such-post', base));
    check('a missing post answers 404, styled', post.status === 404 && /\.skip-link\s*\{/.test(await pageCss(base, await post.text())), `status ${post.status}`);
  }
}

/** Checks that hold in dev and in production. */
async function checkPage(base, title, more = []) {
  // `/check` is what a user adds first: a page with nothing but a component.
  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
  const html = await (await fetch(`${base}/check`)).text();
  const found = /<title>(.*?)<\/title>/s.exec(html)?.[1];
  check("a plain page has the starter's frame and styles", html.includes('class="skip-link"') && /\.skip-link\s*\{/.test(await pageCss(base, html)));
  check('the page has the layout title', found === title, `got "${found}"`);
  check('the page has the layout description', /<meta name="description" content="[^"]+"/.test(html));
  const css = await pageCss(base, html);
  for (const [name, re] of [...more, ['p-4', /\.p-4\s*\{/], ['a theme color', /\.text-brand\s*\{/], ['an arbitrary value', /\.bg-\\\[var\\\(--accent\\\)\\\]/], ['a variant', /\.md\\:hover\\:underline/]]) {
    check(`Tailwind: ${name}`, re.test(css));
  }
  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
  const icon = await fetch(`${base}/favicon.ico`);
  check('app/favicon.ico is served', icon.ok && (await icon.text()) === 'ICON', `status ${icon.status}`);
  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
  const api = await fetch(`${base}/api/check`);
  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
  const alias = await (await fetch(`${base}/alias`)).text();
  check('a component imported as @/components/… renders', alias.includes('aliased-component'));
  for (const file of ['a.png', 'b.css', 'c.js', 'd.pdf']) {
    const res = await fetch(new URL(`/drawn/${file}`, base));
    check(`a route answers at an address ending in ${file.slice(1)}`, (await res.text()) === `drawn /drawn/${file}`, `status ${res.status}`);
  }
  check('an API route answers', api.ok && (await api.json()).pong === true, `status ${api.status}`);
}

/** What search engines, social networks and browsers get from a built app. */
async function checkSharing(base) {
  const get = async (path) => {
    const res = await fetch(base + path, { redirect: 'manual', signal: AbortSignal.timeout(60_000) });
    return { res, body: Buffer.from(await res.arrayBuffer()) };
  };

  const shared = await get('/share/hello');
  const head = shared.body.toString().split('</head>')[0];
  if (!htmlStarter) check('the page names its own social image, in full', head.includes('<meta property="og:image" content="https://site.test/share/hello/opengraph-image" />'));
  check('the page is shared under its own title', head.includes('<meta property="og:title" content="Shared" />'));
  check('one theme-color tag', (head.match(/name="theme-color"/g) ?? []).length <= 1);
  const cache = shared.res.headers.get('cache-control');
  // The shop shows the visitor's cart on every page: a shared cache would show it to others.
  if (template === 'ecommerce') check('a page with the visitor\'s cart is never stored', /no-store/.test(cache), cache);
  else check('a page without forms or scripts can be cached', /^public, max-age=0/.test(cache) && !shared.res.headers.has('set-cookie'), `${cache} ${shared.res.headers.get('set-cookie')}`);

  // A picture and a drawn social image need React components.
  if (!htmlStarter) await checkImages(get, shared);

  const sitemap = (await get('/sitemap.xml')).body.toString();
  check('the sitemap lists public pages, generated ones too', sitemap.includes('https://site.test/share/hello<') && sitemap.includes('https://site.test/check<'));
  check('the sitemap has no hidden or login page', !/hidden|orders|audit/.test(sitemap));
  const slash = await get('/check/');
  check('the address with a slash redirects', slash.res.status === 308 && slash.res.headers.get('location') === '/check');
  check('the starter security contact is not published', (await get('/.well-known/security.txt')).res.status === 404);
}

/** A form as a user would write it, sent as a browser without JavaScript does. */
async function checkForm(base) {
  const page = await fetch(new URL('/form', base));
  const token = /name="_csrf" value="([^"]+)"/.exec(await page.text())?.[1] ?? '';
  const cookie = page.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  // The app has a siteUrl by now, and then takes forms from that address only.
  const send = (csrf) => fetch(new URL('/api/form', base), { method: 'POST', redirect: 'manual', headers: { cookie, origin: 'https://site.test' }, body: new URLSearchParams({ _csrf: csrf, name: 'Ada' }) });
  const sent = await send(token);
  check('a form is received', sent.status === 303 && sent.headers.get('location') === '/check?name=Ada', `status ${sent.status}`);
  check('a forged form is not', (await send('0'.repeat(64))).status === 403);
}

async function checkImages(get, shared) {
  const card = await get('/share/hello/opengraph-image');
  const pixels = await sharp(card.body).removeAlpha().raw().toBuffer({ resolveWithObject: true }).catch(() => null);
  check('the social image is a drawn PNG', card.res.headers.get('content-type') === 'image/png' && pixels?.info.width === 1200 && pixels.data[1] === 255 && pixels.data[0] === 0, card.res.headers.get('content-type'));

  const url = /\/_pledge\/image\?[^" ]*w=640[^" ]*f=avif[^" ]*/.exec(shared.body.toString())?.[0].replaceAll('&amp;', '&');
  const image = await get(url ?? '/no-image-url');
  const meta = await sharp(image.body).metadata().catch(() => ({}));
  check('images are resized: 640 px AVIF, kept for a year', image.res.headers.get('content-type') === 'image/avif' && meta.width === 640 && /immutable/.test(image.res.headers.get('cache-control')), `${url} ${image.res.headers.get('content-type')} ${meta.width}`);
}

try {
  console.log(`New ${template} app in ${work}`);
  for (const dir of ['cli', 'create-pledge-app']) run('pnpm', ['pack', '--pack-destination', work], join(ROOT, 'packages', dir));
  const tarball = (prefix) => `file:${join(work, readdirSync(work).find((f) => f.startsWith(prefix) && f.endsWith('.tgz'))).replace(/\\/g, '/')}`;
  // The scaffolder as npm unpacks it: a file missing from the package shows here.
  mkdirSync(join(work, 'scaffolder'));
  writeFileSync(join(work, 'scaffolder/package.json'), '{"private":true}');
  run('npm', ['install', '--no-audit', '--no-fund', tarball('create-pledge-app-')], join(work, 'scaffolder'));
  run('node', [join(work, 'scaffolder/node_modules/create-pledge-app/bin/create-pledge-app.js'), 'app', '--template', template, '--yes'], work);
  const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
  pkg.dependencies.pledgestack = tarball('pledgestack-');
  pkg.overrides = { ...pkg.overrides, 'create-pledge-app': tarball('create-pledge-app-') };
  if (process.env.PLEDGEPACK_RANGE) pkg.overrides.pledgepack = process.env.PLEDGEPACK_RANGE;
  writeFileSync(join(app, 'package.json'), JSON.stringify(pkg, null, 2));
  // Resolved from scratch by npm: nothing from this workspace.
  rmSync(join(app, 'node_modules'), { recursive: true, force: true });
  rmSync(join(app, 'pnpm-lock.yaml'), { force: true });
  run('npm', ['install', '--no-audit', '--no-fund'], app);

  console.log('\nthe app as it comes');
  let own = '';
  try {
    run('npm', ['test'], app);
  } catch (err) {
    own = `${err.stdout}${err.stderr}`;
  }
  check('its own tests pass (npm test)', own === '', own.slice(-1500));
  // Before the pages below are added: those read input without a schema on purpose.
  let lint = '';
  try {
    run('npm', ['run', 'lint'], app);
  } catch (err) {
    lint = `${err.stdout}${err.stderr}`;
  }
  check('npm run lint passes', lint === '', lint.slice(-1500));
  const bin = join(app, 'node_modules/pledgestack/dist/bin.js');
  run('node', [bin, 'build'], app);
  // A build that lists no routes would pass every check made per route.
  const routes = JSON.parse(readFileSync(join(app, '.pledge/__pledge_ps_manifest.json'), 'utf8')).routes ?? [];
  const missing = missingPages(readdirSync(join(app, 'app'), { recursive: true }), routes);
  check('the build lists every page', missing.length === 0 && routes.length > 0, `missing: ${missing.join(', ') || 'all routes'}`);
  await withServer('start', checkStarter, '/no-such-page');

  // A page, an icon and an API route a user would add.
  const layout = readFileSync(join(app, 'app/layout.tsx'), 'utf8');
  // The portfolio takes its name from content.ts.
  const title = /title: ['`]([^'`]+)['`]/.exec(layout)[1].replace('${profile.name}', () => /name: '([^']+)'/.exec(readFileSync(join(app, 'app/content.ts'), 'utf8'))[1]);
  mkdirSync(join(app, 'app/check'), { recursive: true });
  mkdirSync(join(app, 'app/api/check'), { recursive: true });
  writeFileSync(join(app, 'app/check/page.tsx'), 'export default function Check() {\n  return <h1 className="p-4 text-brand bg-[var(--accent)] md:hover:underline">check</h1>;\n}\n');
  writeFileSync(join(app, 'app/api/check/route.ts'), "const marker = 'server-code-marker';\nexport async function GET() {\n  return Response.json({ pong: marker.length > 0 });\n}\n");
  // An address made by a route may end like a file (the portal's signed links do).
  mkdirSync(join(app, 'app/drawn/[name]'), { recursive: true });
  writeFileSync(join(app, 'app/drawn/[name]/route.ts'), "export async function GET(request: Request) {\n  return new Response('drawn ' + new URL(request.url).pathname);\n}\n");
  writeFileSync(join(app, 'app/favicon.ico'), 'ICON');
  const page = (dir, code) => {
    mkdirSync(join(app, 'app', dir), { recursive: true });
    writeFileSync(join(app, 'app', dir, 'page.tsx'), code);
  };
  mkdirSync(join(app, 'components'), { recursive: true });
  const aliased = htmlStarter
    ? "export function Aliased() {\n  return <b>aliased-component</b>;\n}\n"
    : "import { useState } from 'react';\nexport function Aliased() {\n  const [n] = useState('aliased-component');\n  return <b>{n}</b>;\n}\n";
  writeFileSync(join(app, 'components/Aliased.tsx'), aliased);
  if (serverLayout) {
    page('alias', "import Live from './Live.sprout';\nexport default function Alias() {\n  return <Live />;\n}\n");
    writeFileSync(join(app, 'app/alias/Live.sprout.tsx'), "import { sprout } from 'pledgestack/client';\nimport { Aliased } from '@/components/Aliased';\nexport default sprout('Live', Aliased);\n");
  } else {
    page('alias', `import { Aliased } from '@/components/Aliased';\n${htmlStarter ? '' : "export const hydration = 'full';\n"}export default function Alias() {\n  return <Aliased />;\n}\n`);
  }
  page('form', `import { csrfToken } from 'pledgestack/server';\n${htmlStarter ? '' : "export const hydration = 'none';\n"}export const metadata = { robots: 'noindex' };\nexport default async function FormPage() {\n  return <form method="post" action="/api/form"><input type="hidden" name="_csrf" value={await csrfToken()} /><label>Name <input name="name" /></label><button>Send</button></form>;\n}\n`);
  mkdirSync(join(app, 'app/api/form'), { recursive: true });
  writeFileSync(join(app, 'app/api/form/route.ts'), "import { verifyCsrf } from 'pledgestack/kit';\nexport async function POST(request: Request) {\n  const form = await request.formData();\n  if (!verifyCsrf(request, form.get('_csrf'))) return new Response('forged', { status: 403 });\n  return new Response(null, { status: 303, headers: { location: `/check?name=${form.get('name')}` } });\n}\n");
  page('hidden', "export const metadata = { robots: 'noindex' };\nexport default function Hidden() {\n  return <h1>hidden</h1>;\n}\n");
  const share = `${htmlStarter ? '' : "import { Image } from 'pledgestack/image';\nexport const hydration = 'none';\n"}export const metadata = { title: 'Shared', themeColor: '#123456' };\nexport const generateStaticParams = async () => [{ slug: 'hello' }];\nexport default function Share({ params }: { params: { slug: string } }) {\n  return <div><h1>{params.slug}</h1><${htmlStarter ? 'img' : 'Image'} src="/photo.png" alt="A photo" width={800} height={400} /></div>;\n}\n`;
  page('share/[slug]', share);
  if (!htmlStarter) writeFileSync(join(app, 'app/share/[slug]/opengraph-image.tsx'), "export default function Card({ params }: { params: { slug: string } }) {\n  return <div style={{ display: 'flex', width: 1200, height: 630, background: '#00ff00' }}>Hi {params.slug}</div>;\n}\n");
  await sharp({ create: { width: 800, height: 400, channels: 3, background: '#cc0000' } }).png().toFile(join(app, 'public/photo.png'));
  const config = join(app, 'pledge.config.ts');
  writeFileSync(config, readFileSync(config, 'utf8').replace('defineConfig({', "defineConfig({\n  siteUrl: 'https://site.test',"));
  appendFileSync(join(app, 'app/globals.css'), '\n@theme { --color-brand: #123456; }\n');

  console.log('\npledge dev');
  await withServer('dev', async (base) => {
    await checkPage(base, title);
    // A class added while the server runs, asked for by the same page.
    const page = join(app, 'app/check/page.tsx');
    writeFileSync(page, readFileSync(page, 'utf8').replace('p-4', 'p-4 mt-7'));
    await checkPage(base, title, [['a class added later', /\.mt-7\s*\{/]]);
    if (!htmlStarter) {
      // The browser gets the file itself, transformed (needs pledgepack 0.6.0).
      // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
      const importer = await (await fetch(`${base}/app/alias/${serverLayout ? 'Live.sprout' : 'page'}.tsx`)).text();
      // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
      const aliased = await fetch(`${base}/components/Aliased.tsx`);
      check('the browser finds @/components/… too', importer.includes('"/components/Aliased.tsx"') && /javascript/.test(aliased.headers.get('content-type')), aliased.headers.get('content-type'));
    }
    // The tests start a server of their own, next to the one a developer has open.
    // Not with run(): that would stop reading what this server prints.
    const tests = await new Promise((done) => {
      const child = spawn('npm', ['test'], { cwd: app, shell });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      child.once('close', (code) => done(code === 0 ? '' : `exit ${code}\n${out}`));
    });
    check('npm test passes while pledge dev is running', tests === '', tests.slice(-1500));
    for (const path of ['/app/api/check/route.ts', '/app/api/check/%72oute.ts', '/__pledge_router']) {
      const text = await (await fetch(new URL(path, base))).text();
      check(`no API route code at ${path}`, !text.includes('server-code-marker') && !/from '[^']*route\.ts'/.test(text));
    }
  });

  let types = '';
  try {
    run('node', [join(app, 'node_modules/pledgestack/dist/bin.js'), 'typecheck'], app);
  } catch (err) {
    types = `${err.stdout}${err.stderr}`;
  }
  check('pledge typecheck passes', types === '', types.slice(-600));

  console.log('\npledge build');
  let out = '';
  for (const pass of ['first', 'second']) {
    out = run('node', [join(app, 'node_modules/pledgestack/dist/bin.js'), 'build'], app);
    check(`${pass} build finishes`, out.includes('Build complete'));
  }
  check('app/favicon.ico is in the output', existsSync(join(app, '.pledge/public/favicon.ico')));

  console.log('\npledge start');
  await withServer('start', async (base) => {
    await checkPage(base, title);
    await checkForm(base);
    await checkSharing(base);
  });

  console.log('\na build on Vercel');
  const onVercel = execFileSync('node', [join(app, 'node_modules/pledgestack/dist/bin.js'), 'build'], { cwd: app, shell, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64e6, env: { ...process.env, VERCEL: '1' } });
  check('it writes a server function', onVercel.includes('a server function and files for the CDN'));
  const paths = Object.entries({ ...PRODUCTION[template], '/check': 200, '/photo.png': 200 }).map(([path, status]) => `${path}=${status}`);
  const served = spawnSync('node', [join(ROOT, 'scripts/vercel-output-e2e.mjs'), app, ...paths], { encoding: 'utf8' });
  check('the function and the files answer as Vercel serves them', served.status === 0, `${served.stdout}${served.stderr}`.split('\n').filter((l) => !l.includes('✓')).join('\n').slice(-1500));

  // The blog's pages never run in the browser.
  if (!htmlStarter) {
    console.log('\nserver code in a page that runs in the browser');
    page('mixed', "import { cookies } from 'pledgestack/server';\nexport const hydration = 'full';\nexport default function Mixed() {\n  return <h1>{typeof cookies}</h1>;\n}\n");
    let refused = '';
    try {
      run('node', [join(app, 'node_modules/pledgestack/dist/bin.js'), 'build'], app);
    } catch (err) {
      refused = `${err.stdout}${err.stderr}`;
    }
    check('the build names the page, the import and the fix', refused.includes('app/mixed/page.tsx:1') && refused.includes('pledgestack/server') && refused.includes("hydration = 'none'"), refused.slice(-400));
  }
} catch (err) {
  console.error(err.stdout?.slice?.(-3000) ?? '', err.stderr?.slice?.(-3000) ?? '');
  console.error(err);
  failures.push('the run itself');
} finally {
  if (process.argv.includes('--keep')) console.log(`\nKept ${work}`);
  else rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

if (failures.length > 0) {
  console.error(`\n✗ ${failures.length} check(s) failed: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('\n✓ a new app works in dev and in production');
