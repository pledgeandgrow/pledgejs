// Starts this app and checks that its pages answer. Run it with `npm test`.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
let base;
let server;
/** Asks the app under test. */
const get = (path, init) => fetch(new URL(path, base), { signal: AbortSignal.timeout(30_000), ...init });
/** The demo user who runs the platform. */
const operator = { headers: { cookie: 'demo_role=operator' } };

before(async () => {
  const port = await new Promise((done) => {
    const probe = createServer().listen(0, () => {
      const free = probe.address().port;
      probe.close(() => done(free));
    });
  });
  base = `http://localhost:${port}`;
  const pledge = fileURLToPath(new URL('../node_modules/pledgestack/dist/bin.js', import.meta.url));
  server = spawn(process.execPath, [pledge, 'dev', '--port', String(port)], {
    cwd: root,
    // Its own group on Linux and macOS, so that the bundler it starts stops with it.
    detached: process.platform !== 'win32',
    env: { ...process.env, NODE_ENV: 'development' },
  });
  let log = '';
  server.stdout.on('data', (chunk) => (log += chunk));
  server.stderr.on('data', (chunk) => (log += chunk));
  for (let tries = 0; tries < 200; tries++) {
    if (server.exitCode !== null) throw new Error(`pledge dev stopped:\n${log}`);
    if (await get('/').then(() => true, () => false)) return;
    await new Promise((next) => setTimeout(next, 300));
  }
  throw new Error(`pledge dev did not answer within a minute:\n${log}`);
});

after(async () => {
  if (!server?.pid || server.exitCode !== null) return;
  const stopped = new Promise((done) => server.once('exit', done));
  if (process.platform === 'win32') {
    // taskkill stops the bundler as well. It gives up when a process of the
    // group ends at that moment, so the server is stopped directly then.
    spawn('taskkill', ['/T', '/F', '/PID', String(server.pid)], { stdio: 'ignore' }).once('exit', (code) => code !== 0 && server.kill());
  } else process.kill(-server.pid, 'SIGKILL');
  await stopped;
});

for (const path of ['/', '/users', '/roles', '/tenants', '/audit', '/jobs', '/settings']) {
  test(`${path} has a title, a heading and a main area`, async () => {
    const page = await get(path, operator);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<title>[^<]+<\/title>/);
    assert.equal(html.match(/<h1[\s>]/g)?.length, 1);
    assert.equal(html.match(/<main[\s>]/g)?.length, 1);
  });
}

test('an unknown address answers 404', async () => {
  assert.equal((await get('/no-such-page')).status, 404);
});

test('a viewer cannot open the settings or the audit log', async () => {
  for (const path of ['/settings', '/audit', '/jobs']) {
    assert.equal((await get(path, { headers: { cookie: 'demo_role=viewer' } })).status, 403, path);
  }
});

test('the admin of a customer cannot open the pages about all customers', async () => {
  for (const path of ['/tenants', '/jobs']) {
    assert.equal((await get(path, { headers: { cookie: 'demo_role=admin' } })).status, 403, path);
  }
});

test('a post without the form token is refused', async () => {
  const post = await get('/api/users/role', { method: 'POST', body: new URLSearchParams({ id: 'u-alan', role: 'manager' }) });
  assert.equal(post.status, 403);
});
