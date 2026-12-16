// ROADMAP goal 93: fixture app for the browser security suite.
//
// Starts the framework's real Node server (packages/cli/dist/server.js — run
// `pnpm build:packages` first) on a temp app with two routes, plus a
// separate "attacker" origin that posts a cross-site form to it.
//
//   APP:      https://localhost:<E2E_PORT>      (default 4173)
//   ATTACKER: http://127.0.0.1:<E2E_PORT + 1>   (a different site)
//
// The app is served over TLS (a throwaway self-signed certificate; the
// browsers run with ignoreHTTPSErrors) as in production: NODE_ENV=production
// makes the action-token cookie `Secure` with the `__Host-` prefix, and WebKit
// does not store Secure cookies from plain-http localhost the way Chromium and
// Firefox do (ROADMAP-2 goal 193).
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const PORT = Number(process.env.E2E_PORT ?? 4173);
const ATTACKER_PORT = PORT + 1;
process.env.NODE_ENV = 'production';
process.env.PLEDGE_SECRET ??= 'e2e-fixture-secret-0123456789abcdef0123456789';

const server = await import(new URL('../../packages/cli/dist/server.js', import.meta.url).href);

// The server action the forms post to (registered in this process — the
// action endpoint dispatches to the same registry).
const submitted = [];
const addTodo = server.serverAction(async (data) => {
  submitted.push(String(data.get('title') ?? ''));
  return { ok: true };
}, { id: 'e2e/actions#addTodo' });
const ACTION_ID = addTodo.__pledgeActionId;
globalThis.__e2e = { ACTION_ID, submitted };

// Route modules are loaded from the temp app; they reach fixture state
// through globalThis.__e2e.
const HOME = `
import { randomBytes } from 'node:crypto';
export async function GET() {
  const token = randomBytes(32).toString('hex');
  const { ACTION_ID } = globalThis.__e2e;
  const html = \`<!doctype html><html><head><meta charset="utf-8"><title>PledgeStack e2e</title>
<script>window.__violations = []; document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(e.effectiveDirective)); window.__legit = true;</script>
</head><body>
<h1>PledgeStack e2e fixture</h1>
<form id="add" method="post" action="/__pledge__/action">
  <input type="hidden" name="$pledge_action" value="\${ACTION_ID}">
  <input type="hidden" name="_csrf" value="\${token}">
  <input type="hidden" name="$pledge_redirect" value="/done">
  <input name="title" value="from the browser">
  <button id="submit" type="submit">Add</button>
</form>
<img id="injected" src="/does-not-exist.png" onerror="window.__pwned = true">
</body></html>\`;
  const headers = new Headers({ 'content-type': 'text/html; charset=utf-8' });
  // Served over HTTPS: the server reads only the __Host- cookie there (goal 53).
  headers.append('set-cookie', '__Host-pledge_csrf=' + token + '; Path=/; Secure; SameSite=Lax; HttpOnly');
  return new Response(html, { headers });
}
`;
const DONE = `
export async function GET() {
  const last = globalThis.__e2e.submitted.at(-1) ?? '';
  const safe = last.replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  return new Response('<!doctype html><html><body><h1 id="done">done</h1><p id="last">' + safe + '</p></body></html>', {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}
`;

// ROADMAP-2 goal 130: a page whose slow section streams in after the shell.
// Built output is plain ESM; React comes from the fixture (same instance as
// the server's renderer).
const serverRequire = createRequire(new URL('../../packages/cli/dist/server.js', import.meta.url));
globalThis.__e2e.React = (await import(pathToFileURL(serverRequire.resolve('react')).href)).default;
globalThis.__e2e.slowData = () => new Promise((r) => setTimeout(() => r('slow widget: 42 orders'), 1500));
// The shell carries a realistic header and intro: WebKit's network layer holds
// back the first 512 bytes of a response (content sniffing) before the parser
// sees any of it, so a shell smaller than that is never observable early in
// WebKit, whatever the server flushes. Real pages' shells (head tags,
// navigation) are well past it; keep the fixture's first flush over 1 KiB.
const SLOW_PAGE = `
const { createElement: h, Suspense, use } = globalThis.__e2e.React;
function Slow({ data }) {
  return h('p', { id: 'slow' }, use(data));
}
const NAV = ['Overview', 'Orders', 'Customers', 'Products', 'Invoices', 'Shipping', 'Returns', 'Reports', 'Settings'];
export default function SlowPage() {
  return h('main', null,
    h('header', null,
      h('nav', { 'aria-label': 'Dashboard sections' },
        h('ul', null, NAV.map((n) => h('li', { key: n }, h('a', { href: '/' + n.toLowerCase() }, n))))),
      h('p', null, 'Every figure below is computed on the server from the orders placed in the last thirty days. ' +
        'The summary renders first; the slow widget streams in when its query completes, without blocking the page ' +
        'and without any inline script outside the per-request nonce.')),
    h('h1', { id: 'shell' }, 'Orders dashboard'),
    h(Suspense, { fallback: h('p', { id: 'pending' }, 'Loading slow widget…') }, h(Slow, { data: globalThis.__e2e.slowData() })),
  );
}
`;
const SLOW_LOADING = `
const { createElement: h } = globalThis.__e2e.React;
export default function Loading() { return h('p', { id: 'route-loading' }, 'Loading…'); }
`;

const root = mkdtempSync(join(tmpdir(), 'pledge-e2e-'));
mkdirSync(join(root, 'app', 'slow'), { recursive: true });
mkdirSync(join(root, '.pledge', 'server', 'slow'), { recursive: true });
for (const [file, src] of [['page', SLOW_PAGE], ['loading', SLOW_LOADING]]) {
  writeFileSync(join(root, 'app', 'slow', `${file}.tsx`), src);
  writeFileSync(join(root, '.pledge', 'server', 'slow', `${file}.js`), src);
}
writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
for (const [dir, src] of [['home', HOME], ['done', DONE]]) {
  mkdirSync(join(root, 'app', dir), { recursive: true });
  writeFileSync(join(root, 'app', dir, 'route.ts'), src);
  mkdirSync(join(root, '.pledge', 'server', dir), { recursive: true });
  writeFileSync(join(root, '.pledge', 'server', dir, 'route.js'), src);
}

// ROADMAP-2 goal 107: a CONTRACT-V3 build's asset table. pledgepack writes
// the chunks under <outDir>/client/ and its manifest becomes
// <outDir>/__pledge__/route-assets.json (url → integrity, per-page entries).
// The spec checks every /__pledge__/ response against it.
const CHUNKS = {
  'runtime.js': 'window.__runtimeLoaded = true;\n',
  'route-assets-page.js': 'import "./runtime.js";\nwindow.__routeLoaded = true;\ndocument.getElementById("mf").dataset.hydrated = "yes";\n',
  'app.css': '#mf { color: rgb(1, 2, 3); }\n',
};
mkdirSync(join(root, '.pledge', 'client'), { recursive: true });
mkdirSync(join(root, '.pledge', '__pledge__'), { recursive: true });
const sri = (s) => `sha384-${createHash('sha384').update(s).digest('base64')}`;
const integrity = {};
for (const [name, body] of Object.entries(CHUNKS)) {
  writeFileSync(join(root, '.pledge', 'client', name), body);
  integrity[`/__pledge__/client/${name}`] = sri(body);
}
// Not in the manifest: must never be served.
writeFileSync(join(root, '.pledge', 'client', 'unlisted.js'), 'window.__unlisted = true;\n');
const ref = (name) => ({ url: `/__pledge__/client/${name}`, integrity: integrity[`/__pledge__/client/${name}`] });
const routeAssets = {
  version: 1,
  integrity,
  pages: {
    'app/assets-page/page.tsx': {
      path: '/assets-page', hydration: 'full',
      scripts: [ref('route-assets-page.js')], preload: [ref('runtime.js')], styles: [ref('app.css')],
      js: { raw: 0, gzip: 0, brotli: 0 },
    },
    'app/slow/page.tsx': { path: '/slow', hydration: 'none', scripts: [], preload: [], styles: [], js: { raw: 0, gzip: 0, brotli: 0 } },
  },
};
writeFileSync(join(root, '.pledge', '__pledge__', 'route-assets.json'), JSON.stringify(routeAssets));
globalThis.__e2e.routeAssets = routeAssets;
const ASSETS_PAGE = `
const { createElement: h } = globalThis.__e2e.React;
export default function AssetsPage() { return h('main', { id: 'mf' }, 'manifest page'); }
`;
const MANIFEST_ROUTE = `
export async function GET() { return Response.json(globalThis.__e2e.routeAssets); }
`;
mkdirSync(join(root, 'app', 'assets-page'), { recursive: true });
mkdirSync(join(root, '.pledge', 'server', 'assets-page'), { recursive: true });
writeFileSync(join(root, 'app', 'assets-page', 'page.tsx'), ASSETS_PAGE);
writeFileSync(join(root, '.pledge', 'server', 'assets-page', 'page.js'), ASSETS_PAGE);
mkdirSync(join(root, 'app', 'build-manifest'), { recursive: true });
mkdirSync(join(root, '.pledge', 'server', 'build-manifest'), { recursive: true });
writeFileSync(join(root, 'app', 'build-manifest', 'route.ts'), MANIFEST_ROUTE);
writeFileSync(join(root, '.pledge', 'server', 'build-manifest', 'route.js'), MANIFEST_ROUTE);

const config = {
  rootDir: root,
  appDir: 'app',
  publicDir: 'public',
  outDir: '.pledge',
  defaultRuntime: 'node',
  rsc: false,
  tailwind: false,
  output: 'standalone',
  securityHeaders: true,
  rateLimit: false,
};
const tls = server.createSelfSignedCertificate(['localhost', '127.0.0.1'], { days: 1 });
server.startNodeServer({ config, port: PORT, hostname: 'localhost', https: { key: tls.key, cert: tls.cert } });

// Attacker origin: a page on another site with a form aimed at the app.
createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html><body>
<form id="evil" method="post" action="https://localhost:${PORT}/__pledge__/action">
  <input type="hidden" name="$pledge_action" value="${ACTION_ID}">
  <input type="hidden" name="_csrf" value="guessed-token">
  <input name="title" value="csrf attack">
  <button id="attack" type="submit">Win a prize</button>
</form></body></html>`);
}).listen(ATTACKER_PORT, '127.0.0.1');

console.log(`[e2e] app https://localhost:${PORT}  attacker http://127.0.0.1:${ATTACKER_PORT}`);
