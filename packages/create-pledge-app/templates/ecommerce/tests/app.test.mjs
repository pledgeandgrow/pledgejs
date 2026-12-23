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
const get = (path, init) => fetch(new URL(path, base), init);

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
    if (await fetch(new URL(base)).then(() => true, () => false)) return;
    await new Promise((next) => setTimeout(next, 300));
  }
  throw new Error(`pledge dev did not answer within a minute:\n${log}`);
});

after(() => {
  if (!server?.pid || server.exitCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/T', '/F', '/PID', String(server.pid)], { stdio: 'ignore' });
  else process.kill(-server.pid, 'SIGKILL');
});

for (const path of ['/', '/?category=home&sort=price', '/products/coffee-maker', '/cart', '/orders']) {
  test(`${path} has a title, a heading and a main area`, async () => {
    const page = await get(path);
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

test('customers cannot open the admin pages, staff can', async () => {
  assert.equal((await get('/admin/orders')).status, 403);
  assert.equal((await get('/admin/orders', { headers: { cookie: 'demo_role=staff' } })).status, 200);
});

test('prices come from the database, whatever the cart cookie says', async () => {
  const cart = await get('/cart', { headers: { cookie: 'cart=coffee-maker:2,no-such-thing:9' } });
  assert.match(await cart.text(), /Total: .*\$159\.98/);
});
