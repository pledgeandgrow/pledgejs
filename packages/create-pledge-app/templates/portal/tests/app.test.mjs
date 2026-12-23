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

for (const path of ['/', '/projects', '/team', '/accept-invite']) {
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

test('one organisation never sees the projects of another', async () => {
  const page = async (tenant) => (await get('/projects', { headers: { cookie: `demo_tenant=${tenant}` } })).text();
  assert.match(await page('acme'), /Website relaunch/);
  const globex = await page('globex');
  assert.match(globex, /Mobile app/);
  assert.doesNotMatch(globex, /Website relaunch/);
});

test('an uploaded image opens with its signed link, and with no other', async () => {
  const list = await (await get('/projects')).text();
  const project = /href="(\/projects\/[^"/]+)"/.exec(list)[1];
  const page = await get(project);
  const cookie = page.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const form = new FormData();
  form.set('_csrf', /name="_csrf" value="([^"]+)"/.exec(await page.text())[1]);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  form.set('file', new File([png], 'dot.png', { type: 'image/png' }));
  const sent = await get(`/api${project}/files`, { method: 'POST', body: form, headers: { cookie, origin: base, accept: 'text/html' }, redirect: 'manual' });
  assert.equal(sent.status, 303);

  const link = /href="(\/files\/[^"]+\.png\?[^"]+)"/.exec(await (await get(project, { headers: { cookie } })).text())[1].replaceAll('&amp;', '&');
  const image = await get(link);
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  assert.equal((await get(link.split('?')[0])).status, 403);
});
