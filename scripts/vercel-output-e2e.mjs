#!/usr/bin/env node
/**
 * Serves `<app>/.vercel/output` as Vercel does and checks what comes back:
 * files by the routing rules, everything else from the function. The function
 * runs from a copy outside the project, so a file or package that was left
 * out is missed here and not after the deploy.
 *
 *   node scripts/vercel-output-e2e.mjs <app> [--serve] [path=status …]
 *
 * Prints one line per path; exits 1 when a status is not the expected one.
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';

const app = resolve(process.argv[2] ?? '.');
const output = join(app, '.vercel', 'output');
const config = JSON.parse(readFileSync(join(output, 'config.json'), 'utf8'));
const HOST = 'my-site.vercel.app';

/** A Node launcher like Vercel's: the default export answers (req, res). */
const LAUNCHER = `import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
const { handler, launcherType, runtime } = JSON.parse(readFileSync('.vc-config.json', 'utf8'));
if (launcherType !== 'Nodejs' || !/^nodejs\\d+\\.x$/.test(runtime)) throw new Error('not a Node function');
const started = performance.now();
const { default: answer } = await import('./' + handler);
const server = createServer((req, res) => answer(req, res)).listen(0, '127.0.0.1', () => process.send({ port: server.address().port, ms: Math.round(performance.now() - started) }));
`;

let work;
let child;
let functionPort = 0;
const func = join(output, 'functions', '__pledge.func');
if (existsSync(func)) {
  work = mkdtempSync(join(tmpdir(), 'pledge-vercel-'));
  cpSync(func, work, { recursive: true });
  writeFileSync(join(work, 'launcher.mjs'), LAUNCHER);
  // Only what a function gets: no variable of this shell.
  const env = Object.fromEntries(['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'HOME'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));
  for (const pair of (process.env.VERCEL_E2E_ENV ?? '').split(' ').filter(Boolean)) env[pair.slice(0, pair.indexOf('='))] = pair.slice(pair.indexOf('=') + 1);
  child = spawn(process.execPath, ['launcher.mjs'], { cwd: work, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...env, VERCEL: '1', VERCEL_ENV: 'production', VERCEL_URL: 'my-site-abc123.vercel.app', VERCEL_PROJECT_PRODUCTION_URL: HOST, PLEDGE_SECRET: 'e2e-secret-e2e-secret-e2e-secret-1234', PLEDGE_SESSION_SECRET: 'e2e-session-e2e-session-e2e-session-1234' } });
  const ready = await new Promise((ok, fail) => {
    child.once('message', ok);
    child.once('exit', (code) => fail(new Error(`the function ended at start (exit ${code})`)));
  });
  functionPort = ready.port;
  console.log(`function ready in ${ready.ms} ms`);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
/** Static file for a path: a named override, the file itself, or a folder's index.html. */
function fileFor(path) {
  for (const [file, { path: as }] of Object.entries(config.overrides ?? {})) if (path === `/${as}`) return file;
  for (const file of [path.slice(1), `${path.slice(1)}/index.html`.replace(/^\//, '')]) {
    const full = join(output, 'static', file);
    if (file && !file.includes('..') && existsSync(full) && statSync(full).isFile()) return file;
  }
  return null;
}

const edge = createServer((req, res) => {
  const path = decodeURI(new URL(req.url, `https://${HOST}`).pathname);
  const headers = {};
  let status = 200;
  let phase = '';
  for (const route of config.routes) {
    if (route.handle) {
      phase = route.handle;
      if (phase !== 'filesystem') continue;
      const file = fileFor(path);
      if (!file) continue;
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'X-Served-By': 'cdn', ...headers });
      res.end(readFileSync(join(output, 'static', file)));
      return;
    }
    if (!new RegExp(route.src.startsWith('^') ? route.src : `^${route.src}$`).test(encodeURI(path))) continue;
    Object.assign(headers, route.headers);
    if (route.continue) continue;
    status = route.status ?? 200;
    if (route.dest === '/__pledge') {
      // Vercel writes the forwarding headers anew.
      const upstream = request({ host: '127.0.0.1', port: functionPort, path: req.url, method: req.method, headers: { ...req.headers, 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https', 'x-forwarded-host': req.headers.host, 'x-vercel-ip-country': req.headers['x-test-country'] ?? 'FR' } }, (answer) => {
        res.writeHead(answer.statusCode, { ...answer.headers, 'X-Served-By': 'function' });
        answer.pipe(res);
      });
      upstream.on('error', (err) => { res.writeHead(502); res.end(String(err)); });
      req.pipe(upstream);
      return;
    }
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'X-Served-By': 'cdn' });
    res.end(readFileSync(join(output, 'static', route.dest)));
    return;
  }
  res.writeHead(404);
  res.end('no route');
});
await new Promise((ok) => edge.listen(Number(process.env.PORT ?? 0), '127.0.0.1', ok));
const { port } = edge.address();

const send = (path, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, fail) => {
  const req = request({ host: '127.0.0.1', port, path, method, headers: { host: HOST, ...headers } }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => ok({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
  });
  req.setTimeout(20_000, () => req.destroy(new Error(`${path}: no answer in 20 s`)));
  req.on('error', fail);
  req.end(body);
});

if (process.argv.includes('--serve')) {
  console.log(`http://127.0.0.1:${port}`);
} else {
  let failed = 0;
  const check = (what, ok) => { if (!ok) failed++; console.log(`  ${ok ? '✓' : '✗'} ${what}`); };
  try {
    const wanted = process.argv.slice(3).filter((a) => a.startsWith('/'));
    for (const entry of wanted.length ? wanted : ['/=200']) {
      const [, path, expected] = /^(.*)=(\d+)$/.exec(entry) ?? [];
      const res = await send(path);
      check(`${path} → ${res.status} from the ${res.headers['x-served-by']}`, res.status === Number(expected));
      // What a page loads has to be there too.
      if (!String(res.headers['content-type']).includes('text/html')) continue;
      check(`${path} has a CSP and is sent as HTTPS`, !functionPort || (Boolean(res.headers['content-security-policy']) && Boolean(res.headers['strict-transport-security'])));
      for (const asset of new Set([...res.text.matchAll(/(?:src|href)="(\/__pledge__\/[^"]+)"/g)].map((m) => m[1]))) {
        const file = await send(asset);
        if (file.status !== 200 || !/nosniff/.test(file.headers['x-content-type-options'] ?? (functionPort ? '' : 'nosniff'))) check(`${path} loads ${asset} (${file.status})`, false);
      }
    }
    if (functionPort) {
      check('another host name is refused', (await send('/', { headers: { host: 'evil.example' } })).status === 421);
      // 421: not a name of this app. A page may still ask for a sign-in.
      check('the deployment\'s own address answers', ![421, 500, 502].includes((await send('/', { headers: { host: 'my-site-abc123.vercel.app' } })).status));
      // Vercel's copy is read-only. `data` is the folder the starters declare as their own.
      const wrote = readdirSync(work, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !existsSync(join(e.parentPath, e.name).replace(work, func))).map((e) => join(e.parentPath, e.name).slice(work.length + 1).replace(/\\/g, '/')).filter((f) => f !== 'launcher.mjs' && !f.startsWith('data/'));
      check(`the server wrote no file of its own${wrote.length ? `: ${wrote.join(', ')}` : ''}`, wrote.length === 0);
      check('a post from another site is refused', (await send('/', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' }, body: 'a=1' })).status === 403);
    }
  } finally {
    child?.kill();
    edge.close();
    if (child?.exitCode === null) await new Promise((ok) => child.once('exit', ok));
    if (work) rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log(failed ? `✗ ${failed} check(s) failed` : '✓ the Vercel output works');
  process.exit(failed ? 1 : 0);
}
