#!/usr/bin/env node
/**
 * ROADMAP-2 goal 121: `pledge dev --https` end to end — a browser logs in to
 * the saas starter over https in dev and gets a Secure `__Host-` session
 * cookie, as in production.
 *
 *   PLEDGEPACK_BINARY=… node scripts/dev-https-e2e.mjs [--keep]
 *
 * The certificate is the one `pledge dev --https` generates at startup
 * (.pledge/dev-https/); nothing is installed in a trust store: the Node
 * client pins that certificate, the browser context accepts it with
 * `ignoreHTTPSErrors`. Port: DEV_HTTPS_E2E_PORT (default 4194).
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:https';
import { join } from 'node:path';
import { cleanup, E2eFailure, fail, launchBrowser, requireBuiltWorkspace, scaffoldStarter } from './starter-fixture.mjs';

const keep = process.argv.includes('--keep');
const PORT = Number(process.env.DEV_HTTPS_E2E_PORT ?? 4194);
const ORIGIN = `https://localhost:${PORT}`;

function httpsGet(path, ca) {
  return new Promise((resolve, reject) => {
    const req = request({ host: 'localhost', port: PORT, path, ca }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

async function killTree(child) {
  if (child.exitCode !== null) return;
  if (process.platform === 'win32') {
    await new Promise((res) => {
      const tk = spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { stdio: 'ignore' });
      tk.on('close', res);
      tk.on('error', res);
    });
  } else {
    child.kill('SIGKILL');
  }
}

let dir;
let server;
let browser;
let log = '';
let exitCode = 1;
try {
  requireBuiltWorkspace();
  dir = await scaffoldStarter('saas');
  server = spawn(process.execPath, [join(dir, 'node_modules/pledgestack/dist/bin.js'), 'dev', '--https', '--port', String(PORT), '--hostname', 'localhost'], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PLEDGE_SANDBOXED: '1',
      NO_COLOR: '1',
      PLEDGE_SECRET: randomBytes(32).toString('hex'),
      PLEDGE_SESSION_SECRET: randomBytes(32).toString('hex'),
    },
  });
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  // 1. The dev server answers over TLS with the certificate it generated.
  const certFile = join(dir, '.pledge', 'dev-https', 'cert.pem');
  let home = null;
  for (let i = 0; i < 300 && !home; i++) {
    if (server.exitCode !== null) fail(`pledge dev --https exited ${server.exitCode}`);
    if (existsSync(certFile)) home = await httpsGet('/', readFileSync(certFile, 'utf8')).catch(() => null);
    if (!home) await new Promise((r) => setTimeout(r, 200));
  }
  if (!home) fail('pledge dev --https did not answer over https');
  if (home.status !== 200) fail(`GET / over https: ${home.status}`);
  if (!/self-signed certificate/.test(log)) fail('pledge dev --https did not report its self-signed certificate');
  if (home.headers['strict-transport-security']) fail('the dev server must not send HSTS (it would pin localhost to https)');
  console.log('dev-https-e2e: pledge dev serves / over https with its own certificate');

  // 2. A browser logs in over https and gets a Secure __Host- session cookie.
  browser = await launchBrowser();
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const res = await page.goto(`${ORIGIN}/`);
  if (!res || res.status() !== 200) fail(`browser GET / over https: ${res?.status()}`);
  if (!page.url().startsWith('https://')) fail(`not on https: ${page.url()}`);

  const login = await page.evaluate(async () => {
    const r = await fetch('/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'e2e-user' }) });
    return { status: r.status, body: await r.text() };
  });
  if (login.status !== 200) fail(`login POST /api/session: ${login.status} ${login.body}`);

  const cookies = await context.cookies(ORIGIN);
  const session = cookies.find((c) => c.name === '__Host-pledge_session');
  if (!session) fail(`no __Host-pledge_session cookie after login (cookies: ${cookies.map((c) => c.name).join(', ')})`);
  if (!session.secure || !session.httpOnly || session.path !== '/' || session.domain !== 'localhost') {
    fail(`session cookie flags: ${JSON.stringify({ secure: session.secure, httpOnly: session.httpOnly, path: session.path, domain: session.domain })}`);
  }
  if (cookies.some((c) => c.name === '__pledge_session')) fail('a plain-name session cookie was set');
  const token = cookies.find((c) => c.name === '__Host-pledge_at');
  if (!token || !token.secure) fail(`expected a Secure __Host-pledge_at action token over https (cookies: ${cookies.map((c) => c.name).join(', ')})`);
  if ((await page.evaluate(() => document.cookie)).includes('pledge_session')) fail('the session cookie is visible to scripts');

  const me = await page.evaluate(async () => (await fetch('/api/session')).json());
  if (me?.session?.userId !== 'e2e-user') fail(`GET /api/session after login: ${JSON.stringify(me)}`);
  console.log('dev-https-e2e: logged in over https; __Host-pledge_session is Secure, HttpOnly, Path=/, host-only');

  // 3. Logout revokes it.
  await page.evaluate(async () => { await fetch('/api/session', { method: 'DELETE' }); });
  const after = await page.evaluate(async () => (await fetch('/api/session')).json());
  if (after?.session !== null) fail(`session still valid after logout: ${JSON.stringify(after)}`);
  console.log('dev-https-e2e: logout clears the session');

  console.log('\ndev-https-e2e: OK');
  exitCode = 0;
} catch (e) {
  console.error(`\ndev-https-e2e: FAIL — ${e instanceof E2eFailure ? e.message : e?.stack ?? e}`);
  if (log) console.error(`--- server log ---\n${log.slice(-4000)}`);
} finally {
  await browser?.close().catch(() => {});
  if (server) await killTree(server);
  cleanup(dir, keep);
}
process.exit(exitCode);
