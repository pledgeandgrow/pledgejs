/**
 * Shared helpers for the starter end-to-end scripts (ROADMAP-2 goals 168,
 * 171, 178, 180): scaffold a starter from the workspace with no install and
 * no network, build it with pledgepack, run `pledge start`, drive a browser.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export class E2eFailure extends Error {}
export function fail(message) {
  throw new E2eFailure(message);
}

export function requireBuiltWorkspace() {
  if (!process.env.PLEDGEPACK_BINARY || !existsSync(process.env.PLEDGEPACK_BINARY)) fail('set PLEDGEPACK_BINARY to the pledgepack binary');
  for (const dist of ['packages/cli/dist/bin.js', 'packages/kit/dist/index.js', 'packages/create-pledge-app/dist/index.js']) {
    if (!existsSync(join(ROOT, dist))) fail(`${dist} is missing — run pnpm build:packages first`);
  }
}

/**
 * Copies `templates/<template>` into a temp dir and links the workspace
 * packages in as node_modules (junctions: no admin rights on Windows). The
 * kit is copied, not linked: React is its peer dependency, and a junction
 * would resolve the workspace's dev copy of React (two Reacts: hooks fail).
 */
export async function scaffoldStarter(template, { extraDependencies = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), `pledge-${template}-e2e-`));
  cpSync(join(ROOT, 'packages/create-pledge-app/templates', template), dir, { recursive: true });
  const cpa = await import(pathToFileURL(join(ROOT, 'packages/create-pledge-app/dist/index.js')).href);
  const pkg = cpa.generatePackageJson(`${template}-e2e`, { pledgestack: '0.0.0', pledgepack: '0.0.0' }, template);
  Object.assign(pkg.dependencies, extraDependencies);
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(cpa.generateTsConfig(), null, 2));

  const nm = join(dir, 'node_modules');
  mkdirSync(join(nm, '@pledgestack'), { recursive: true });
  const link = (name, target) => symlinkSync(target, join(nm, name), 'junction');
  // The framework is copied too: pledgepack's dev server only serves files under the app root.
  const cliDir = join(nm, 'pledgestack');
  mkdirSync(cliDir, { recursive: true });
  for (const f of ['package.json', 'tsconfig-base.json']) cpSync(join(ROOT, 'packages/cli', f), join(cliDir, f));
  cpSync(join(ROOT, 'packages/cli/dist'), join(cliDir, 'dist'), { recursive: true });
  const cliPkg = JSON.parse(readFileSync(join(ROOT, 'packages/cli/package.json'), 'utf8'));
  for (const dep of Object.keys(cliPkg.dependencies ?? {})) {
    if (dep.startsWith('@')) mkdirSync(join(nm, dep.split('/')[0]), { recursive: true });
    if (!existsSync(join(nm, dep))) link(dep, realpathSync(join(ROOT, 'packages/cli/node_modules', dep)));
  }
  link('@pledgestack/secret', join(ROOT, 'packages/secret'));
  for (const dep of ['react', 'react-dom']) link(dep, join(ROOT, 'packages/cli/node_modules', dep));
  link('vitest', join(ROOT, 'node_modules/vitest'));
  const kitDir = join(nm, '@pledgestack/kit');
  mkdirSync(kitDir, { recursive: true });
  cpSync(join(ROOT, 'packages/kit/package.json'), join(kitDir, 'package.json'));
  cpSync(join(ROOT, 'packages/kit/dist'), join(kitDir, 'dist'), { recursive: true });
  const kitPkg = JSON.parse(readFileSync(join(ROOT, 'packages/kit/package.json'), 'utf8'));
  for (const dep of Object.keys(kitPkg.dependencies ?? {})) link(dep, realpathSync(join(ROOT, 'packages/kit/node_modules', dep)));
  return dir;
}

/** Runs the CLI in `dir`, echoing its output; returns the spawnSync result. */
export function pledge(dir, args, env = {}) {
  const r = spawnSync(process.execPath, [join(dir, 'node_modules/pledgestack/dist/bin.js'), ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024,
  });
  process.stdout.write(r.stdout ?? '');
  process.stderr.write(r.stderr ?? '');
  return r;
}

/** `pledge build`, failing on modules that could not load (logged, not fatal, in the CLI). */
export function buildStarter(dir) {
  const build = pledge(dir, ['build'], { NODE_ENV: 'production' });
  if (build.status !== 0) fail(`pledge build failed (exit ${build.status})`);
  const log = `${build.stdout}\n${build.stderr}`;
  if (/Failed to load module|Prerendering .* failed/.test(log)) fail('a module failed to load during the build');
  return log;
}

/**
 * Starts `pledge start` (or `command`, e.g. `dev`) on `port` and calls `fn(base, log)`; always stops it.
 * The workspace packages are junctions outside the app, which Node's
 * permission sandbox (pledge start relaunches under it) cannot read, so the
 * server runs unsandboxed here.
 */
export async function withServer(dir, port, env, fn, { command = 'start' } = {}) {
  const server = spawn(process.execPath, [join(dir, 'node_modules/pledgestack/dist/bin.js'), command, '--port', String(port), '--hostname', '127.0.0.1'], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PLEDGE_SECRET: randomBytes(32).toString('hex'), PLEDGE_SANDBOXED: '1', ...env },
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  try {
    let up = false;
    for (let i = 0; i < 150 && !up; i++) {
      // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
      up = !!(await fetch(`${base}/api/health`).catch(() => null));
      if (!up && server.exitCode !== null) break;
      if (!up) await new Promise((r) => setTimeout(r, 200));
    }
    if (!up) fail(`server did not start:\n${log}`);
    await fn(base, () => log).catch((e) => {
      if (e instanceof E2eFailure) e.message += `\n--- server log ---\n${log.slice(-4000)}`;
      throw e;
    });
  } finally {
    server.kill();
    if (server.exitCode === null) await new Promise((r) => server.once('exit', r));
  }
}

/** Chromium from Playwright, else the installed Chrome or Edge (never downloads a browser). */
export async function launchBrowser() {
  const { chromium } = await import('@playwright/test');
  const errors = [];
  for (const opts of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try {
      return await chromium.launch(opts);
    } catch (e) {
      errors.push(e.message.split('\n')[0]);
    }
  }
  fail(`no browser available: ${errors.join('; ')}`);
}

/** Runs axe-core (WCAG 2.1 A/AA rules) in the page; returns its violations. */
export async function axe(page, selector) {
  // Evaluated over the DevTools protocol, so the app's strict CSP stays on for the page itself.
  await page.evaluate(readFileSync(join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8'));
  return page.evaluate(async (sel) => {
    const result = await globalThis.axe.run(sel ?? document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return result.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target.join(' ')).slice(0, 5) }));
  }, selector);
}

/** Removes the scaffolded app unless --keep. */
export function cleanup(dir, keep) {
  if (!dir) return;
  if (keep) {
    console.log(`kept ${dir}`);
    return;
  }
  // A just-stopped server can still be writing its cache: retry, and never
  // turn a passing run into a failure over a leftover temp folder.
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (e) {
    console.warn(`warning: could not remove ${dir}: ${e?.code ?? e}`);
  }
}
