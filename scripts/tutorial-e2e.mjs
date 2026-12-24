#!/usr/bin/env node
/**
 * The tutorial runs (ROADMAP goal 90): docs/tutorial/admin-dashboard.md,
 * executed as written.
 *
 * Reads the tutorial's fenced blocks in order and acts on the directive
 * above each one (`scripts/check-docs-examples.mjs` requires one on every
 * code and shell block there):
 *
 *   <!-- tutorial: run -->              shell lines, run in the app
 *   <!-- tutorial: expect-output -->    each line appears in the previous run's output
 *   <!-- tutorial: write <path> -->     the block is the whole file
 *   <!-- tutorial: replace <path> -->   leading imports are added; the declaration
 *                                       (with its doc comment) replaces the one of the same name
 *   <!-- tutorial: excerpt <path> -->   every line (minus `//` comments) is in the file
 *   <!-- tutorial: serve -->            `npx pledge dev` / `npx pledge start`: started, then the
 *                                       checks for what the tutorial says to try there
 *
 * Shell lines map onto the workspace, offline: `npx create-pledge-app <name>
 * --template <t>` scaffolds the starter with the workspace packages linked
 * in place of `npm install` (scripts/starter-fixture.mjs), `npx pledge …`
 * runs the workspace CLI, `node <file>` runs in the app. Anything else
 * fails the run, so the tutorial cannot grow a command this script does not
 * execute. Servers run on a free port, and `pledge start` in its sandbox, as
 * for a reader. The production server is started twice: the order made in the
 * first one must still be there.
 *
 *   PLEDGEPACK_BINARY=… node scripts/tutorial-e2e.mjs [--keep] [--no-browser]
 *
 * At the end the app is type-checked with the workspace TypeScript: a
 * diagnostic in any file the tutorial wrote, replaced or generated fails the
 * run (files the starter shipped untouched are only reported).
 *
 * Prints the time each step took and the total.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractBlocks } from './check-docs-examples.mjs';
import { cleanup, E2eFailure, fail, launchBrowser, pledge, requireBuiltWorkspace, ROOT, scaffoldStarter, withServer } from './starter-fixture.mjs';

export const TUTORIAL = 'docs/tutorial/admin-dashboard.md';
const keep = process.argv.includes('--keep');
const noBrowser = process.argv.includes('--no-browser') || process.env.PLEDGE_E2E_NO_BROWSER === '1';
const PORT = Number(process.env.TUTORIAL_E2E_PORT ?? 4191);

/** Splits a shell line into words; double and single quotes group (no escapes, no variables). */
export function shellWords(line) {
  const words = [];
  for (const m of line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) words.push(m[1] ?? m[2] ?? m[3]);
  return words;
}

/** The tutorial's directive blocks, in document order. */
export function tutorialBlocks(text = readFileSync(join(ROOT, TUTORIAL), 'utf8')) {
  return extractBlocks(TUTORIAL, text).filter((b) => b.tutorial);
}

const toLf = (s) => s.replace(/\r\n/g, '\n');

/**
 * `replace`: adds the block's leading `import` lines the file lacks (after
 * its last import), then swaps the declaration of the same name, together
 * with the doc comment right above it, for the block's version.
 */
export function applyReplace(source, block) {
  const crlf = source.includes('\r\n');
  let src = toLf(source);
  const lines = toLf(block).split('\n');
  let i = 0;
  const imports = [];
  while (i < lines.length && (/^import\s/.test(lines[i]) || lines[i].trim() === '')) {
    if (lines[i].trim()) imports.push(lines[i]);
    i++;
  }
  const body = lines.slice(i).join('\n').replace(/\n+$/, '');
  const decl = /^export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/m.exec(body);
  if (!decl) throw new Error('replace: the block declares no exported function');
  const at = new RegExp(`^export\\s+(?:default\\s+)?(?:async\\s+)?function\\s+${decl[1]}\\b`, 'm').exec(src);
  if (!at) throw new Error(`replace: the file has no exported function ${decl[1]}`);
  let start = at.index;
  // Include the doc comment directly above the declaration.
  const before = src.slice(0, start);
  const doc = /\/\*\*[\s\S]*?\*\/\n$/.exec(before);
  if (doc && !doc[0].slice(3).includes('/**')) start = before.length - doc[0].length;
  const end = src.indexOf('\n}\n', at.index);
  if (end < 0) throw new Error(`replace: no closing brace for ${decl[1]}`);
  src = `${src.slice(0, start)}${body}\n${src.slice(end + 3)}`;
  const missing = imports.filter((imp) => !src.includes(imp));
  if (missing.length) {
    const importLines = [...src.matchAll(/^import\s[^\n]*\n/gm)];
    const last = importLines.at(-1);
    const pos = last ? last.index + last[0].length : 0;
    src = `${src.slice(0, pos)}${missing.join('\n')}\n${src.slice(pos)}`;
  }
  return crlf ? src.replace(/\n/g, '\r\n') : src;
}

/** A tiny cookie jar + form client for the server under test. */
export function client(base) {
  const jar = new Map();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const remember = (res) => {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || /max-age=0|expires=thu, 01 jan 1970/i.test(c)) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
  const request = async (path, init = {}) => remember(
    // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
    await fetch(`${base}${path}`, { redirect: 'manual', ...init, headers: { cookie: cookie(), ...init.headers } }),
  );
  return {
    jar,
    get: (path) => request(path),
    /** A form post; `accept: application/json` makes kit routes answer with the action's status. */
    post: (path, fields, headers = {}) => request(path, {
      method: 'POST',
      body: new URLSearchParams(fields),
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base, 'sec-fetch-site': 'same-origin', ...headers },
    }),
  };
}

/** Hidden inputs of the first form posting to `action` in `html`. */
export function hiddenFields(html, action) {
  const form = new RegExp(`<form[^>]*action="${action.replace(/[/]/g, '\\/')}"[^>]*>([\\s\\S]*?)</form>`).exec(html);
  if (!form) fail(`no form posting to ${action}`);
  const fields = {};
  for (const tag of form[1].match(/<input[^>]*>/g) ?? []) {
    if (!/type="hidden"/.test(tag)) continue;
    const name = /name="([^"]*)"/.exec(tag)?.[1];
    const value = /value="([^"]*)"/.exec(tag)?.[1] ?? '';
    if (name) fields[name] = value.replace(/&amp;/g, '&');
  }
  return fields;
}

const JSON_API = { accept: 'application/json' };

async function expectStatus(resP, want, what) {
  const res = await resP;
  const ok = Array.isArray(want) ? want.includes(res.status) : res.status === want;
  console.log(`    ${ok ? '✓' : '✗'} ${what} → ${res.status}${res.headers.get('location') ? ` ${res.headers.get('location')}` : ''}`);
  if (!ok) fail(`${what}: expected ${want}, got ${res.status}\n${(await res.text()).slice(0, 600)}`);
  return res;
}

async function page(c, path, mustContain = [], mustNotContain = []) {
  const res = await expectStatus(c.get(path), 200, `GET ${path}`);
  const html = await res.text();
  for (const t of mustContain) if (!html.includes(t)) fail(`GET ${path}: missing ${JSON.stringify(t)}`);
  for (const t of mustNotContain) if (html.includes(t)) fail(`GET ${path}: should not contain ${JSON.stringify(t)}`);
  return html;
}

/**
 * What the sign-in page's GuardFields sprout does in a browser: solve the
 * proof-of-work puzzle (its challenge and difficulty are in the signed form
 * token) and wait out the minimum fill time (`protect: 'strict'`, 1.5 s).
 */
async function solveGuard(fields) {
  const payload = JSON.parse(Buffer.from(String(fields._guard ?? '').split('.')[0], 'base64url').toString('utf8'));
  let nonce = 0;
  const zeroBits = (d) => { let n = 0; for (const b of d) { if (b === 0) { n += 8; continue; } return n + Math.clz32(b) - 24; } return n; };
  while (payload.d > 0 && zeroBits(createHash('sha256').update(`pledge-pow|${payload.i}|${nonce}`).digest()) < payload.d) nonce++;
  await new Promise((r) => setTimeout(r, 1600));
  return { ...fields, _pow: payload.d > 0 ? String(nonce) : '' };
}

export async function signIn(c, email, password) {
  const html = await page(c, '/login', ['Sign in']);
  const fields = hiddenFields(html, '/api/auth/login');
  if (!fields._guard) fail('the sign-in form has no _guard field (pledge add auth generates a hardened form)');
  const res = await expectStatus(c.post('/api/auth/login', { ...(await solveGuard(fields)), email, password }), 303, `sign in as ${email}`);
  if (res.headers.get('location') !== '/') fail(`sign in as ${email}: redirected to ${res.headers.get('location')}`);
  if (![...c.jar.keys()].some((k) => /pledge_session$/.test(k))) fail('no session cookie after sign-in');
}

async function signOut(c) {
  const html = await page(c, '/');
  await expectStatus(c.post('/api/auth/logout', hiddenFields(html, '/api/auth/logout')), 303, 'sign out');
}

/** Step 2's `npx pledge dev`: sign in on the dev server, the layout shows the real user. */
async function checkDev(base, passwords) {
  const c = client(base);
  await signIn(c, 'ada@acme.example', passwords['ada@acme.example']);
  await page(c, '/', ['Ada Lovelace (admin)', 'Sign out', 'href="/orders"']);
  await signOut(c);
  await page(c, '/login', ['Sign in']);
}

/** Step 6's `npx pledge start`: everything steps 2–5 promise, against the production build. */
async function checkProduction(base, passwords) {
  const anon = client(base);
  await expectStatus(anon.get('/orders'), 401, 'signed out: GET /orders');
  await expectStatus(anon.get('/api/orders'), 401, 'signed out: GET /api/orders');
  // The sign-in is a hardened form: a bot that posts the right password at once, without the puzzle, is refused.
  const loginForm = hiddenFields(await page(anon, '/login', ['Sign in']), '/api/auth/login');
  const bot = await expectStatus(anon.post('/api/auth/login', { ...loginForm, email: 'ada@acme.example', password: passwords['ada@acme.example'] }), 303, 'bot sign-in (no puzzle, too fast)');
  if (bot.headers.get('location') !== '/login?error=1' && !bot.headers.get('location')?.endsWith('/login?error=1')) fail(`bot sign-in: redirected to ${bot.headers.get('location')}`);
  if ([...anon.jar.keys()].some((k) => /pledge_session$/.test(k))) fail('bot sign-in got a session cookie');

  const ada = client(base);
  await signIn(ada, 'ada@acme.example', passwords['ada@acme.example']);
  await page(ada, '/orders', ['<h1>Orders</h1>', 'href="/orders/new"']);
  const form = await page(ada, '/orders/new', ['<h1>New order</h1>', 'name="customer"', 'name="total"']);
  const hidden = hiddenFields(form, '/api/orders');
  if (!hidden._csrf) fail('the new-order form has no _csrf field');

  // Step 4: server-side validation (the one-letter name), then the message on the page.
  const invalid = await expectStatus(ada.post('/api/orders', { ...hidden, customer: 'A', total: '12.50', status: 'open' }), 303, 'invalid order (customer "A")');
  if (!/\/orders\/new\?error=1$/.test(invalid.headers.get('location') ?? '')) fail(`invalid order: redirected to ${invalid.headers.get('location')}`);
  await page(ada, '/orders/new?error=1', ['role="alert"', 'The order was not saved']);
  // A forged post (wrong token) is refused and creates nothing: back to the form, 403 for an API client.
  const forged = { ...hidden, _csrf: 'f'.repeat(64), _submission: 'f'.repeat(32), customer: 'Mallory', total: '1.00', status: 'open' };
  await expectStatus(ada.post('/api/orders', forged), 303, 'forged post (wrong CSRF token), browser form');
  await expectStatus(ada.post('/api/orders', forged, JSON_API), 403, 'forged post (wrong CSRF token), API client');
  // A valid order.
  const fresh = hiddenFields(await page(ada, '/orders/new'), '/api/orders');
  const created = await expectStatus(ada.post('/api/orders', { ...fresh, customer: 'Grace Hopper', total: '1250.00', status: 'paid' }), 303, 'valid order');
  if (created.headers.get('location') !== '/orders') fail(`valid order: redirected to ${created.headers.get('location')}`);
  await page(ada, '/orders', ['Grace Hopper'], ['Mallory']);
  const api = await (await expectStatus(ada.get('/api/orders'), 200, 'GET /api/orders')).json();
  if (api.total !== 1) fail(`expected 1 order, got ${JSON.stringify(api)}`);

  // Step 5: the audit log shows the creation and the rejected submission, with the actor.
  const audit = await page(ada, '/audit', ['<h1>Audit log</h1>']);
  const rows = audit.match(/<tr data-action="orders\.create">[\s\S]*?<\/tr>/g) ?? [];
  const has = (outcome) => rows.some((r) => r.includes('Ada Lovelace') && r.includes(`>${outcome}<`));
  console.log(`    ${has('success') && has('invalid') ? '✓' : '✗'} /audit lists orders.create by Ada Lovelace: success and invalid (${rows.length} row(s))`);
  if (!has('success') || !has('invalid')) fail(`audit rows for orders.create:\n${rows.join('\n')}`);
  await signOut(ada);
  await expectStatus(ada.get('/orders'), 401, 'after sign-out: GET /orders');

  // Step 6: the viewer reads orders but cannot create, and cannot read the audit log.
  const alan = client(base);
  await signIn(alan, 'alan@acme.example', passwords['alan@acme.example']);
  await page(alan, '/orders', ['Grace Hopper', 'Alan Turing (viewer)'], ['href="/orders/new"']);
  const alanForm = hiddenFields(await page(alan, '/'), '/api/auth/logout');
  await expectStatus(alan.post('/api/orders', { _csrf: alanForm._csrf, customer: 'Viewer order', total: '5.00', status: 'open' }, JSON_API), 403, 'viewer: POST /api/orders');
  const after = await (await expectStatus(alan.get('/api/orders'), 200, 'viewer: GET /api/orders')).json();
  if (after.total !== 1) fail(`only Ada's order should exist, got ${JSON.stringify(after)}`);
  await expectStatus(alan.get('/audit'), 403, 'viewer: GET /audit');
  await expectStatus(alan.get('/orders/new'), 403, 'viewer: GET /orders/new');
}

/** The pages a reader visits, in Chrome: no page errors, no console errors (CSP, Trusted Types). */
async function checkBrowser(base, passwords) {
  if (noBrowser) {
    console.log('    ⚠ browser check skipped (--no-browser)');
    return;
  }
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const problems = [];
    page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource: .* 40[134]/.test(m.text())) problems.push(`console: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    await page.goto(`${base}/login`);
    await page.fill('input[name="email"]', 'ada@acme.example');
    await page.fill('input[name="password"]', passwords['ada@acme.example']);
    await Promise.all([page.waitForURL(`${base}/`), page.click('button[type="submit"]')]);
    for (const path of ['/', '/orders', '/orders/new', '/audit']) {
      const res = await page.goto(`${base}${path}`);
      if (res?.status() !== 200) problems.push(`${path}: HTTP ${res?.status()}`);
    }
    await page.goto(`${base}/orders/new`);
    await page.fill('input[name="customer"]', 'Ada from the browser');
    await page.fill('input[name="total"]', '42.00');
    await Promise.all([page.waitForURL(`${base}/orders`), page.click('main button[type="submit"]')]);
    if (!(await page.content()).includes('Ada from the browser')) problems.push('the order created in the browser is not listed');
    if (problems.length) fail(`browser:\n  ${problems.join('\n  ')}`);
    console.log('    ✓ Chrome: sign in, /, /orders, /orders/new (submitted), /audit with no page or console errors');
  } finally {
    await browser.close();
  }
}

/** App source files (relative, `/`-separated), outside node_modules and build output. */
function listFiles(dir, sub = '') {
  const out = [];
  for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
    if (['node_modules', '.pledge', '.pledge-cache', 'data'].includes(e.name)) continue;
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, rel));
    else if (/\.(tsx?|mjs)$/.test(e.name)) out.push(rel);
  }
  return out;
}

/** `tsc --noEmit` over the app; fails on diagnostics in files the tutorial created or changed. */
function typecheckApp(dir, starterFiles) {
  console.log('\n▶ typecheck (tsc --noEmit)');
  // The types a real install would bring (devDependencies of the scaffolded package.json).
  mkdirSync(join(dir, 'node_modules/@types'), { recursive: true });
  for (const t of ['react', 'react-dom', 'node']) {
    const at = join(dir, 'node_modules/@types', t);
    if (!existsSync(at)) symlinkSync(realpathSync(join(ROOT, 'node_modules/@types', t)), at, 'junction');
  }
  const r = spawnSync(process.execPath, [join(ROOT, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', '.'], { cwd: dir, encoding: 'utf8' });
  const diagnostics = (r.stdout ?? '').split(/\r?\n(?=\S)/).filter((l) => l.trim());
  const changed = new Set(listFiles(dir).filter((f) => starterFiles.get(f) !== readFileSync(join(dir, f), 'utf8')));
  const own = [];
  for (const d of diagnostics) {
    const file = d.split('(')[0].replace(/\\/g, '/');
    if (changed.has(file)) own.push(d);
    else console.log(`    ⚠ in the starter, untouched by the tutorial: ${d.split('\n')[0]}`);
  }
  if (own.length) fail(`type errors in files the tutorial wrote or generated:\n  ${own.join('\n  ')}`);
  console.log(`    ✓ ${changed.size} file(s) written, replaced or generated by the tutorial type-check`);
}

async function main() {
  requireBuiltWorkspace();
  const blocks = tutorialBlocks();
  if (!blocks.length) fail(`${TUTORIAL} has no tutorial blocks`);
  const started = Date.now();
  let dir = null;
  let appName = null;
  let lastOutput = '';
  let starterFiles = new Map();
  const passwords = {};
  const timings = [];
  try {
    for (const b of blocks) {
      const t0 = Date.now();
      const where = `${TUTORIAL}:${b.line}`;
      const { kind, path } = b.tutorial;
      console.log(`\n▶ ${where} ${kind}${path ? ` ${path}` : ''}`);
      if (kind !== 'run' && kind !== 'serve' && kind !== 'expect-output' && !dir) fail(`${where}: no app yet`);
      if (kind === 'write') {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), `${b.code}\n`);
      } else if (kind === 'replace') {
        const file = join(dir, path);
        writeFileSync(file, applyReplace(readFileSync(file, 'utf8'), b.code));
      } else if (kind === 'excerpt') {
        const file = toLf(readFileSync(join(dir, path), 'utf8'));
        for (const line of b.code.split('\n').map((l) => l.replace(/\s*\/\/.*$/, '').trim()).filter(Boolean)) {
          if (!file.includes(line)) fail(`${where}: ${path} does not contain ${JSON.stringify(line)}`);
        }
      } else if (kind === 'expect-output') {
        for (const line of b.code.split('\n').map((l) => l.trim()).filter(Boolean)) {
          if (!lastOutput.includes(line)) fail(`${where}: the output above does not contain ${JSON.stringify(line)}\n--- output ---\n${lastOutput}`);
        }
      } else if (kind === 'run') {
        lastOutput = '';
        for (const raw of b.code.split('\n')) {
          const line = raw.replace(/\s#.*$/, '').trim();
          if (!line) continue;
          const [cmd, ...args] = shellWords(line);
          console.log(`  $ ${line}`);
          if (cmd === 'npx' && args[0] === 'create-pledge-app') {
            const template = args[args.indexOf('--template') + 1];
            appName = args[1];
            dir = await scaffoldStarter(template);
            starterFiles = new Map(listFiles(dir).map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
            console.log(`    scaffolded ${template} into ${dir} (workspace packages linked instead of npm install)`);
          } else if (cmd === 'cd') {
            if (args[0] !== appName) fail(`${where}: cd ${args[0]} is not the app (${appName})`);
          } else if (cmd === 'npx' && args[0] === 'pledge') {
            const r = pledge(dir, args.slice(1));
            const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
            lastOutput += out;
            if (r.status !== 0) fail(`${where}: \`${line}\` exited ${r.status}`);
            if (args[1] === 'build' && /Failed to load module|Prerendering .* failed/.test(out)) fail(`${where}: a module failed to load during the build`);
          } else if (cmd === 'node' && args[0] && !args[0].startsWith('-')) {
            const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', env: process.env });
            process.stdout.write(r.stdout ?? '');
            process.stderr.write((r.stderr ?? '').replace(/^.*ExperimentalWarning: SQLite.*\n.*--trace-warnings.*\n/gm, ''));
            lastOutput += `${r.stdout ?? ''}${r.stderr ?? ''}`;
            if (r.status !== 0) fail(`${where}: \`${line}\` exited ${r.status}`);
            for (const m of (r.stdout ?? '').matchAll(/^\w+ (\S+@\S+) \(id [^)]+\), password: (\S+)$/gm)) passwords[m[1]] = m[2];
          } else {
            fail(`${where}: tutorial-e2e does not know how to run \`${line}\``);
          }
        }
      } else if (kind === 'serve') {
        const [cmd, tool, sub] = shellWords(b.code.trim());
        if (cmd !== 'npx' || tool !== 'pledge' || !['dev', 'start'].includes(sub)) fail(`${where}: serve blocks run \`npx pledge dev\` or \`npx pledge start\``);
        console.log(`  $ npx pledge ${sub} (port ${PORT})`);
        await withServer(dir, PORT, {}, async (base) => {
          if (sub === 'dev') await checkDev(base, passwords);
          else {
            await checkProduction(base, passwords);
            await checkBrowser(base, passwords);
          }
        }, { command: sub });
        if (sub === 'start') {
          await withServer(dir, PORT, {}, async (base) => {
            const c = client(base);
            await signIn(c, 'ada@acme.example', passwords['ada@acme.example']);
            await page(c, '/orders', ['Grace Hopper']);
            console.log('    ✓ after a restart the order is still there');
          });
        }
      }
      timings.push({ where, kind, path, ms: Date.now() - t0 });
    }
    const t0 = Date.now();
    typecheckApp(dir, starterFiles);
    timings.push({ where: 'typecheck', kind: 'tsc --noEmit', path: null, ms: Date.now() - t0 });
    const total = Date.now() - started;
    console.log('\nTime per block:');
    for (const t of timings) console.log(`  ${(t.ms / 1000).toFixed(1).padStart(6)} s  ${t.where} ${t.kind}${t.path ? ` ${t.path}` : ''}`);
    console.log(`\ntutorial-e2e: ok, every block of ${TUTORIAL} ran in ${(total / 1000).toFixed(1)} s`);
    return 0;
  } finally {
    cleanup(dir, keep);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().then((code) => process.exit(code), (e) => {
    console.error(`\ntutorial-e2e: ${e instanceof E2eFailure ? e.message : e?.stack ?? e}`);
    process.exit(1);
  });
}

