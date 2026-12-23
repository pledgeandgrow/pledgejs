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

for (const path of ['/']) {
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

const send = (path, method, body) =>
  get(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

test('an item can be created, listed, changed and deleted', async () => {
  const created = await send('/api/items', 'POST', { name: 'Widget', id: 'mine' });
  assert.equal(created.status, 201);
  const item = await created.json();
  assert.notEqual(item.id, 'mine');
  assert.equal(created.headers.get('location'), `/api/items/${item.id}`);

  const list = await (await get('/api/items?q=widg&done=false')).json();
  assert.deepEqual(list.items, [item]);

  const changed = await (await send(`/api/items/${item.id}`, 'PATCH', { done: true })).json();
  assert.deepEqual([changed.name, changed.done], ['Widget', true]);

  assert.equal((await send(`/api/items/${item.id}`, 'DELETE')).status, 204);
  assert.equal((await get(`/api/items/${item.id}`)).status, 404);
});

test('wrong input is answered with a message per field', async () => {
  const post = await send('/api/items', 'POST', { name: '' });
  assert.equal(post.status, 422);
  assert.ok((await post.json()).fields.name);
  const list = await get('/api/items?limit=lots');
  assert.equal(list.status, 422);
  assert.ok((await list.json()).fields.limit);
});

test('an unknown endpoint answers with JSON', async () => {
  const res = await get('/api/nothing/here');
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, /No such endpoint/);
});

test('every endpoint in the OpenAPI description exists', async () => {
  const { paths } = await (await get('/api/openapi')).json();
  for (const [path, methods] of Object.entries(paths)) {
    for (const method of Object.keys(methods).filter((m) => m !== 'parameters')) {
      const res = await send(path.replace('{id}', crypto.randomUUID()), method.toUpperCase(), ['post', 'patch'].includes(method) ? { name: 'x' } : undefined);
      assert.ok(String(res.status) in methods[method].responses, `${method} ${path} answered ${res.status}`);
    }
  }
});
