#!/usr/bin/env node
/**
 * End-to-end smoke test: scaffold → install → build → serve → curl.
 *
 * Packs the CLI into a tarball, scaffolds a real app with the workspace
 * create-pledge-app, installs the tarball into it, runs `pledge build`,
 * boots `pledge start` and `pledge dev`, and asserts real HTTP responses.
 * This exercises the same artifact users install from npm — the failure
 * modes it catches (unpublished deps, broken bin wiring, boot crashes)
 * are invisible to the unit suite.
 *
 * Usage: node scripts/e2e-smoke.mjs [--keep]
 * Requires: `pnpm build:packages` + `pnpm --filter create-pledge-app run build`
 * to have run first (CI does this in the e2e job).
 */
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir, platform, arch } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

import { prepareDevFixture, runDevChecks } from './dev-e2e-checks.mjs';
import { normalizeForParity, parityDiff } from './html-parity.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const keep = process.argv.includes('--keep');
const APP_NAME = 'smoke-app';
/**
 * Load each page in headless Chromium and return every page error, console
 * error and failed request. Set PLEDGE_E2E_NO_BROWSER=1 to skip (it says so).
 */
async function checkPagesInBrowser(origin, paths) {
  if (process.env.PLEDGE_E2E_NO_BROWSER === '1') {
    console.log('  ⚠ browser check skipped (PLEDGE_E2E_NO_BROWSER=1)');
    return [];
  }
  const { chromium } = await import('@playwright/test');
  // Playwright's own Chromium if installed, else an installed Chrome or Edge.
  let browser;
  const launchErrors = [];
  for (const opts of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try {
      browser = await chromium.launch(opts);
      break;
    } catch (err) {
      launchErrors.push(String(err.message).split('\n')[0]);
    }
  }
  if (!browser) {
    throw new Error(`no browser to run the page check (run \`npx playwright install chromium\`, or set PLEDGE_E2E_NO_BROWSER=1):\n  ${launchErrors.join('\n  ')}`);
  }
  const problems = [];
  try {
    for (const path of paths) {
      const page = await browser.newPage();
      page.on('pageerror', (err) => problems.push(`${path}: ${err.message}`));
      page.on('console', (msg) => {
        // HTTP errors are reported with their URL by the response handler.
        if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
          problems.push(`${path}: console error: ${msg.text()}`);
        }
      });
      page.on('requestfailed', (req) => problems.push(`${path}: request failed: ${req.url()}`));
      page.on('response', (res) => {
        // The browser asks for /favicon.ico on its own; the template has none.
        if (res.status() >= 400 && new URL(res.url()).pathname !== '/favicon.ico') {
          problems.push(`${path}: HTTP ${res.status()} for ${res.url()}`);
        }
      });
      const res = await page.goto(origin + path, { waitUntil: 'networkidle' });
      if (!res?.ok()) problems.push(`${path}: HTTP ${res?.status() ?? 'no response'}`);
      // Hydration runs after load; give deferred islands a moment.
      await page.waitForTimeout(500);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  if (!problems.length) console.log(`  ✓ ${paths.length} page(s) load in Chromium with no page or console errors`);
  return problems;
}

const START_PORT = 4130;
const DEV_PORT = 4131;

/**
 * ROADMAP goal 11: a build that "passes" while logging resolve errors is a
 * failure. Lines matching this are fatal when `opts.failOnErrorLines` is set.
 */
export const BUILD_ERROR_LINE = /(^|\s)(Error:|✖|✗)|Can't resolve|Cannot resolve|Could not resolve/;

function run(cmd, args, cwd, opts = {}) {
  console.log(`\n\x1b[36m$\x1b[0m ${cmd} ${args.join(' ')}  \x1b[90m(cwd: ${cwd})\x1b[0m`);
  const scan = opts.failOnErrorLines === true;
  const result = spawn(cmd, args, {
    cwd,
    stdio: opts.quiet ? 'pipe' : scan ? ['inherit', 'pipe', 'pipe'] : 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...opts.env },
  });
  let log = '';
  if (scan) {
    result.stdout.on('data', (d) => { process.stdout.write(d); log += d; });
    result.stderr.on('data', (d) => { process.stderr.write(d); log += d; });
  }
  return new Promise((res, rej) => {
    result.on('close', (code) => {
      if (code !== 0) return rej(new Error(`${cmd} ${args.join(' ')} exited ${code}`));
      if (scan) {
        // eslint-disable-next-line no-control-regex -- strip ANSI colours before matching
        const bad = log.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).filter((l) => BUILD_ERROR_LINE.test(l));
        if (bad.length) return rej(new Error(`${cmd} ${args.join(' ')} logged error lines:\n  ${bad.join('\n  ')}`));
      }
      res();
    });
    result.on('error', rej);
  });
}

/** Spawn a long-lived server, poll `url` until it responds or the deadline passes. */
async function waitForServer(cmd, args, cwd, url, { timeoutMs = 120_000, env = {} } = {}) {
  console.log(`\n\x1b[36m$\x1b[0m ${cmd} ${args.join(' ')}  \x1b[90m(background)\x1b[0m`);
  const child = spawn(cmd, args, {
    cwd,
    stdio: 'pipe',
    shell: process.platform === 'win32',
    env: { ...process.env, ...env },
    // Own process group off Windows, so killTree's process.kill(-pid) reaches
    // the pledgepack server `pledge dev` spawns. Without it the group kill
    // failed, only the CLI died, and the orphan held the stdout pipe open:
    // the script never exited after "E2E smoke passed".
    detached: process.platform !== 'win32',
  });
  let stderrTail = '';
  child.stderr?.on('data', (d) => {
    stderrTail = (stderrTail + d).slice(-4000);
  });
  let stdoutTail = '';
  child.stdout?.on('data', (d) => {
    stdoutTail = (stdoutTail + d).slice(-4000);
  });

  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Server exited early (code ${child.exitCode}).\nstdout:\n${stdoutTail}\nstderr:\n${stderrTail}`,
      );
    }
    try {
      // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      return { child, res };
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  await killTree(child);
  throw new Error(
    `Timed out waiting for ${url} (${lastErr}).\nstdout:\n${stdoutTail}\nstderr:\n${stderrTail}`,
  );
}

async function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    // /T kills the process tree — dev/start spawn child servers
    // (the PledgePack dev server) that outlive the parent. Must be awaited:
    // on Windows the killed processes keep file locks on the workspace until
    // they actually exit, and an async taskkill races the rmdir cleanup.
    await new Promise((res) => {
      const tk = spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { stdio: 'ignore' });
      tk.on('close', res);
      tk.on('error', res);
    });
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

async function main() {
  const cliDist = join(repoRoot, 'packages/cli/dist/bin.js');
  const createAppBin = join(repoRoot, 'packages/create-pledge-app/bin/create-pledge-app.js');
  if (!existsSync(cliDist)) throw new Error('packages/cli/dist missing — run `pnpm build:packages` first');
  if (!existsSync(createAppBin)) throw new Error('create-pledge-app not built — run `pnpm --filter create-pledge-app run build`');

  const workDir = mkdtempSync(join(tmpdir(), 'pledge-e2e-'));
  console.log(`\x1b[36mSmoke workspace:\x1b[0m ${workDir}`);

  // ── 1. Pack the CLI into a real tarball (tests the published artifact) ──
  console.log('\n\x1b[1m[1/6] Pack tarballs\x1b[0m');
  // The CLI's only workspace dep is `create-pledge-app` (workspace:*). npm
  // pack keeps the spec verbatim and `npm install` can't resolve it — pack
  // create-pledge-app too and point the CLI manifest at the tarball first.
  const cpaDir = join(repoRoot, 'packages/create-pledge-app');
  const cpaTgz = join(
    cpaDir,
    execSync('npm pack --pack-destination .', { cwd: cpaDir, encoding: 'utf8' }).trim().split('\n').pop().trim(),
  );
  if (!existsSync(cpaTgz)) throw new Error(`npm pack did not produce ${cpaTgz}`);
  console.log(`  → ${basename(cpaTgz)}`);

  const cliPkgPath = join(repoRoot, 'packages/cli/package.json');
  const cliPkgRaw = readFileSync(cliPkgPath, 'utf8');
  const cliPkg = JSON.parse(cliPkgRaw);
  cliPkg.dependencies['create-pledge-app'] = `file:${cpaTgz.replace(/\\/g, '/')}`;
  writeFileSync(cliPkgPath, JSON.stringify(cliPkg, null, 2) + '\n');

  let tgzPath;
  try {
    const packOut = execSync('npm pack --pack-destination .', {
      cwd: join(repoRoot, 'packages/cli'),
      encoding: 'utf8',
    }).trim();
    const tgzName = packOut.split('\n').pop().trim();
    tgzPath = join(repoRoot, 'packages/cli', tgzName);
    if (!existsSync(tgzPath)) throw new Error(`npm pack did not produce ${tgzName}`);
    console.log(`  → ${tgzName}`);
  } finally {
    writeFileSync(cliPkgPath, cliPkgRaw);
    // cpaTgz stays alive — the packed CLI's manifest references it via file:;
    // it is removed in the outer cleanup below.
  }

  try {
    // ── 2. Scaffold a real app (non-interactive) ──────────────────────────
    console.log('\n\x1b[1m[2/6] Scaffold app\x1b[0m');
    await run('node', [
      createAppBin, APP_NAME,
      '--template', 'default', '--framework', 'react', '--no-install',
    ], workDir);
    const appDir = join(workDir, APP_NAME);

    // Point `pledgestack` at the packed tarball — exercises the artifact,
    // not the workspace source.
    const appPkgPath = join(appDir, 'package.json');
    const appPkg = JSON.parse(readFileSync(appPkgPath, 'utf8'));
    appPkg.dependencies.pledgestack = `file:${tgzPath.replace(/\\/g, '/')}`;
    writeFileSync(appPkgPath, JSON.stringify(appPkg, null, 2));

    // ── 3. Install ────────────────────────────────────────────────────────
    console.log('\n\x1b[1m[3/6] Install dependencies\x1b[0m');
    try {
      await run('pnpm', ['install'], appDir);
    } catch {
      await run('npm', ['install', '--no-audit', '--no-fund'], appDir);
    }
    const appBin = join(appDir, 'node_modules', 'pledgestack', 'dist', 'bin.js');
    if (!existsSync(appBin)) throw new Error(`Installed pledgestack has no dist/bin.js at ${appBin}`);

    // Optional: override the installed pledgepack binary with a local build.
    // (Published 0.3.3 mishandled verbatim \\?\ paths on Windows; fixed in
    // 0.4.0 — the override remains for testing a locally-built binary.)
    const ppBinOverride = process.env.PLEDGEPACK_BINARY;
    if (ppBinOverride) {
      const platformKey = `${platform()}-${arch()}`;
      const binName = platform() === 'win32' ? 'pledge.exe' : 'pledge';
      const destDir = join(appDir, 'node_modules', 'pledgepack', 'bin', platformKey);
      mkdirSync(destDir, { recursive: true });
      copyFileSync(ppBinOverride, join(destDir, binName));
      console.log(`  → pledgepack binary overridden with ${ppBinOverride}`);
    }

    // ── 4. Build ──────────────────────────────────────────────────────────
    console.log('\n\x1b[1m[4/6] pledge build\x1b[0m');
    await run('node', [appBin, 'build'], appDir, { env: { NODE_ENV: 'production' }, failOnErrorLines: true });

    // ── 5. pledge start → curl ────────────────────────────────────────────
    console.log('\n\x1b[1m[5/6] pledge start → curl\x1b[0m');
    const start = await waitForServer(
      'node', [appBin, 'start', '--port', String(START_PORT), '--hostname', '127.0.0.1'],
      appDir,
      `http://127.0.0.1:${START_PORT}/`,
      { env: { NODE_ENV: 'production' } },
    );
    const homeHtml = await start.res.text();
    // ROADMAP-2 goal 116: keep the start HTML of each page to diff against dev.
    const PARITY_PATHS = ['/', '/features', '/blog'];
    const startPages = {};
    for (const p of PARITY_PATHS) {
      // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
      const r = await fetch(`http://127.0.0.1:${START_PORT}${p}`).catch(() => null);
      startPages[p] = r?.ok ? await r.text() : null;
    }
    // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
    const health = await fetch(`http://127.0.0.1:${START_PORT}/api/health`).catch(() => null);
    // CONTRACT-V3 (pledgepack >= 0.5.0): the page loads its own entries from
    // pledgepack's chunks, each with SRI, and the chunks are served.
    const v3 = existsSync(join(appDir, '.pledge', '__pledge__', 'route-assets.json'));
    const v3Problems = [];
    if (v3) {
      const tags = [...homeHtml.matchAll(/<(script|link)\b([^>]*)>/gi)]
        .map((m) => ({ attrs: m[2], src: /\b(?:src|href)="(\/__pledge__\/client\/[^"]+)"/.exec(m[2])?.[1] }))
        .filter((t) => t.src);
      if (homeHtml.includes('/__pledge__/client.js')) v3Problems.push('GET / still references the esbuild /__pledge__/client.js');
      // goal 101: the page loads only files listed in the manifest.
      for (const m of homeHtml.matchAll(/\b(?:src|href)="(\/__pledge__\/[^"]+\.(?:m?js|css))"/g)) {
        if (!m[1].startsWith('/__pledge__/client/')) v3Problems.push(`GET / loads ${m[1]}, which is not a manifest chunk`);
      }
      // The default template is `hydration: 'islands'` with no islands: its
      // static pages ship no JavaScript at all.
      if (/<script\b[^>]*\bsrc=/i.test(homeHtml)) v3Problems.push('GET / ships client JS; the default template\'s static pages must ship none (hydration: \'islands\')');
      for (const t of tags) {
        if (!/integrity="sha384-/.test(t.attrs)) v3Problems.push(`${t.src} has no integrity`);
        // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
        const r = await fetch(`http://127.0.0.1:${START_PORT}${t.src}`, { headers: { 'accept-encoding': 'br' } }).catch(() => null);
        if (!r?.ok) v3Problems.push(`${t.src} → ${r?.status ?? 'no response'}`);
      }
      if (!v3Problems.length) console.log(`  ✓ GET / ships no client JS; ${tags.length} pledgepack asset(s) with SRI, all served (CONTRACT-V3)`);
    }
    // Serving the chunks is not running them: load the pages in a real
    // browser. A missing module (react/jsx-runtime) or a Node global used at
    // load time (process) only fails there, after the HTML looked fine.
    let browserProblems = [];
    try {
      browserProblems = await checkPagesInBrowser(`http://127.0.0.1:${START_PORT}`, ['/', '/features', '/blog']);
    } catch (err) {
      await killTree(start.child);
      throw err;
    }
    await killTree(start.child);
    if (browserProblems.length) throw new Error(`Browser errors on the built app:\n  ${browserProblems.join('\n  ')}`);
    if (v3Problems.length) throw new Error(`CONTRACT-V3 page assets:\n  ${v3Problems.join('\n  ')}`);
    assertContains(homeHtml, 'The secure React framework for apps with a login', 'GET / (start)');
    console.log('  ✓ GET / → 200 HTML');
    if (!health?.ok) {
      throw new Error(`/api/health returned ${health?.status ?? 'no response'}`);
    }
    console.log('  ✓ GET /api/health → 200 JSON');

    // ── 6. pledge dev → curl ──────────────────────────────────────────────
    console.log('\n\x1b[1m[6/6] pledge dev → curl\x1b[0m');
    // CONTRACT-V3 §6 (ROADMAP-2 goals 113, 114, 118, 119): a component, a
    // server-only module and a page that throws, for the browser checks below.
    const browserChecks = process.env.PLEDGE_E2E_NO_BROWSER !== '1';
    if (browserChecks) prepareDevFixture(appDir);
    const dev = await waitForServer(
      'node', [appBin, 'dev', '--port', String(DEV_PORT), '--hostname', '127.0.0.1'],
      appDir,
      `http://127.0.0.1:${DEV_PORT}/`,
      { timeoutMs: 180_000 },
    );
    const devHtml = await dev.res.text();
    let devResults = [];
    try {
      assertContains(devHtml, 'The secure React framework for apps with a login', 'GET / (dev)');
      console.log('  ✓ GET / → 200 HTML (dev server)');
      // Dev/prod parity (goal 116), before the dev checks edit the fixture.
      const parityProblems = [];
      for (const p of PARITY_PATHS) {
        // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script just spawned
        const r = await fetch(`http://127.0.0.1:${DEV_PORT}${p}`).catch(() => null);
        const devPage = r?.ok ? await r.text() : null;
        if (devPage === null || startPages[p] === null) {
          parityProblems.push(`${p}: dev ${r?.status ?? 'no response'}, start ${startPages[p] === null ? 'failed' : 'ok'}`);
          continue;
        }
        // The dev fixture (prepared before dev starts) adds its Counter to the home page; nothing else differs.
        const devComparable = browserChecks ? devPage.replace(/<button id="pledge-e2e-counter"[^>]*>[\s\S]*?<\/button>/, '') : devPage;
        const d = parityDiff(normalizeForParity(devComparable), normalizeForParity(startPages[p]));
        if (d) parityProblems.push(`${p} differs at ${d.at}:\n      dev:   …${d.dev}…\n      start: …${d.start}…`);
      }
      if (parityProblems.length) throw new Error(`dev and start render different HTML (goal 116):\n    ${parityProblems.join('\n    ')}`);
      console.log(`  ✓ dev and start render the same HTML for ${PARITY_PATHS.join(', ')} (scripts, styles, nonces aside)`);
      if (browserChecks) devResults = await runDevChecks(appDir, `http://127.0.0.1:${DEV_PORT}`);
      else console.log('  ⚠ dev browser checks skipped (PLEDGE_E2E_NO_BROWSER=1)');
    } finally {
      await killTree(dev.child);
    }
    const devFailed = devResults.filter((r) => !r.ok);
    if (devFailed.length) throw new Error(`pledge dev checks failed:\n  ${devFailed.map((r) => `${r.name}${r.detail ? ` (${r.detail})` : ''}`).join('\n  ')}`);

    console.log('\n\x1b[32m✓ E2E smoke passed\x1b[0m — scaffold → install → build → start → dev all serve real responses\n');
  } finally {
    rmSync(tgzPath, { force: true });
    rmSync(cpaTgz, { force: true });
    if (keep) {
      console.log(`  (kept workspace: ${workDir})`);
    } else {
      // Windows file locks linger briefly after taskkill exits — retry the
      // rmdir, and never let a cleanup failure mask the real test error.
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          rmSync(workDir, { recursive: true, force: true });
          break;
        } catch (e) {
          if (attempt === 4) {
            console.warn(`  ⚠ could not remove ${workDir}: ${e.message}`);
          } else {
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      }
    }
  }
}

function assertContains(haystack, needle, label) {
  if (!haystack.includes(needle)) {
    throw new Error(`${label}: response did not contain ${JSON.stringify(needle)}\n---\n${haystack.slice(0, 2000)}`);
  }
}

main().catch((err) => {
  console.error(`\n\x1b[31m✖ E2E smoke failed:\x1b[0m ${err.message}\n`);
  process.exit(1);
});
