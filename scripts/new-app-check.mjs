#!/usr/bin/env node
/**
 * What a new user gets: pack both packages, scaffold an app outside this
 * repository, install the packages in it, then check it in `pledge dev` and
 * in a production build.
 *
 *   node scripts/new-app-check.mjs [--template dashboard] [--keep]
 *
 * Needs built packages (`pnpm build:packages`). PLEDGEPACK_BINARY picks an
 * unreleased pledgepack. Each check exists because it was once broken in a
 * published version while every unit test passed.
 */
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
const template = arg('--template', 'dashboard');
const work = mkdtempSync(join(tmpdir(), 'pledge-new-app-'));
const app = join(work, 'app');
const shell = process.platform === 'win32';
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
async function withServer(mode, use) {
  const port = await freePort();
  const child = spawn(process.execPath, [join(app, 'node_modules/pledgestack/dist/bin.js'), mode, '--port', String(port)], {
    cwd: app,
    detached: !shell,
    env: { ...process.env, PORT: String(port), NODE_ENV: mode === 'start' ? 'production' : 'development', PLEDGE_SECRET: 'new-app-check-'.repeat(4) },
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const base = `http://localhost:${port}`;
  try {
    const until = Date.now() + 60_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`pledge ${mode} exited with ${child.exitCode}\n${log.slice(-2000)}`);
      // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
      const up = await fetch(`${base}/check`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.ok, () => false);
      if (up) break;
      if (Date.now() > until) throw new Error(`pledge ${mode} did not answer in 60 s\n${log.slice(-2000)}`);
      await new Promise((r) => setTimeout(r, 300));
    }
    await use(base);
  } finally {
    if (shell) execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGKILL');
  }
}

/** Checks that hold in dev and in production. */
async function checkPage(base, title, more = []) {
  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
  const html = await (await fetch(`${base}/check`)).text();
  const found = /<title>(.*?)<\/title>/s.exec(html)?.[1];
  check('the page has the layout title', found === title, `got "${found}"`);
  check('the page has the layout description', /<meta name="description" content="[^"]+"/.test(html));
  let css = '';
  for (const [link] of html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)) {
     
    const res = await fetch(new URL(/href="([^"]+)"/.exec(link)[1], base));
    const text = await res.text();
    const pinned = /integrity="sha384-([^"]+)"/.exec(link)?.[1];
    check('the browser accepts the stylesheet', res.ok && (!pinned || createHash('sha384').update(text).digest('base64') === pinned));
    css += text;
  }
  for (const [name, re] of [...more, ['p-4', /\.p-4\s*\{/], ['a theme color', /\.text-brand\s*\{/], ['an arbitrary value', /\.bg-\\\[var\\\(--accent\\\)\\\]/], ['a variant', /\.md\\:hover\\:underline/]]) {
    check(`Tailwind: ${name}`, re.test(css));
  }
  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
  const icon = await fetch(`${base}/favicon.ico`);
  check('app/favicon.ico is served', icon.ok && (await icon.text()) === 'ICON', `status ${icon.status}`);
  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
  const api = await fetch(`${base}/api/check`);
  check('an API route answers', api.ok && (await api.json()).pong === true, `status ${api.status}`);
}

try {
  console.log(`New ${template} app in ${work}`);
  for (const dir of ['cli', 'create-pledge-app']) run('pnpm', ['pack', '--pack-destination', work], join(ROOT, 'packages', dir));
  const tarball = (prefix) => `file:${join(work, readdirSync(work).find((f) => f.startsWith(prefix) && f.endsWith('.tgz'))).replace(/\\/g, '/')}`;
  run('node', [join(ROOT, 'packages/create-pledge-app/bin/create-pledge-app.js'), 'app', '--template', template, '--yes'], work);
  const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
  pkg.dependencies.pledgestack = tarball('pledgestack-');
  pkg.overrides = { ...pkg.overrides, 'create-pledge-app': tarball('create-pledge-app-') };
  writeFileSync(join(app, 'package.json'), JSON.stringify(pkg, null, 2));
  // Resolved from scratch by npm: nothing from this workspace.
  rmSync(join(app, 'node_modules'), { recursive: true, force: true });
  rmSync(join(app, 'pnpm-lock.yaml'), { force: true });
  run('npm', ['install', '--no-audit', '--no-fund'], app);

  // A page, an icon and an API route a user would add.
  const layout = readFileSync(join(app, 'app/layout.tsx'), 'utf8');
  const title = /title: '([^']+)'/.exec(layout)[1];
  mkdirSync(join(app, 'app/check'), { recursive: true });
  mkdirSync(join(app, 'app/api/check'), { recursive: true });
  writeFileSync(join(app, 'app/check/page.tsx'), 'export default function Check() {\n  return <h1 className="p-4 text-brand bg-[var(--accent)] md:hover:underline">check</h1>;\n}\n');
  writeFileSync(join(app, 'app/api/check/route.ts'), "const marker = 'server-code-marker';\nexport async function GET() {\n  return Response.json({ pong: marker.length > 0 });\n}\n");
  writeFileSync(join(app, 'app/favicon.ico'), 'ICON');
  appendFileSync(join(app, 'app/globals.css'), '\n@theme { --color-brand: #123456; }\n');

  console.log('\npledge dev');
  await withServer('dev', async (base) => {
    await checkPage(base, title);
    // A class added while the server runs, asked for by the same page.
    const page = join(app, 'app/check/page.tsx');
    writeFileSync(page, readFileSync(page, 'utf8').replace('p-4', 'p-4 mt-7'));
    await checkPage(base, title, [['a class added later', /\.mt-7\s*\{/]]);
    for (const path of ['/app/api/check/route.ts', '/app/api/check/%72oute.ts', '/__pledge_router']) {
       
      const text = await (await fetch(base + path)).text();
      check(`no API route code at ${path}`, !text.includes('server-code-marker') && !/from '[^']*route\.ts'/.test(text));
    }
  });

  console.log('\npledge build');
  let out = '';
  for (const pass of ['first', 'second']) {
    out = run('node', [join(app, 'node_modules/pledgestack/dist/bin.js'), 'build'], app);
    check(`${pass} build finishes`, out.includes('Build complete'));
  }
  check('app/favicon.ico is in the output', existsSync(join(app, '.pledge/public/favicon.ico')));

  console.log('\npledge start');
  await withServer('start', (base) => checkPage(base, title));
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
