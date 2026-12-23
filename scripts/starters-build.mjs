#!/usr/bin/env node
/**
 * ROADMAP-2 goal 106 — default budget: every starter builds in strict mode
 * within its JS budget.
 *
 * For each template under packages/create-pledge-app/templates (discovered,
 * so a new starter is covered without editing this script):
 *   1. scaffold it with the packed create-pledge-app (as a user would),
 *   2. switch it to `security: 'strict'`,
 *   3. install the packed `pledgestack` CLI (the toolkit ships inside it),
 *   4. `pledge build` against the pledgepack binary, and
 *   5. check the build passed and every route's client JS (brotli, from
 *      pledgepack's manifest) is within its budget. Under strict mode an
 *      over-budget route is a build error (PP-BUD-001); the script also
 *      checks the numbers itself, so a missing report cannot pass silently.
 *
 * Usage: PLEDGEPACK_BINARY=/path/to/pledge node scripts/starters-build.mjs [--only blog,api] [--keep]
 * PLEDGEPACK_RANGE=^0.5.0 installs another pledgepack than pledgestack asks for, until that one is on npm.
 * Prerequisite: `pnpm build:packages`.
 */
import { execSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { arch, platform, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const templatesDir = join(repoRoot, 'packages/create-pledge-app/templates');
const DEFAULT_BUDGET = 100_000; // DEFAULT_JS_BUDGET_BROTLI (docs/guides/js-budgets.md)

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const onlyArg = args.find((a, i) => a.startsWith('--only=') || args[i - 1] === '--only');
const only = onlyArg ? (onlyArg.startsWith('--only=') ? onlyArg.slice(7) : onlyArg).split(',').filter(Boolean) : null;

/** Every starter template (a directory with a pledge config). */
export function discoverTemplates(dir = templatesDir) {
  return readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isDirectory() && readdirSync(join(dir, name)).some((f) => /^pledge\.config\.(ts|js|mjs)$/.test(f)))
    .sort();
}

/**
 * Strict refuses a per-process session store, so a starter's
 * `store: 'memory'` becomes `'redis'`: the change the comment above it tells
 * a user to make for production (the build does not connect to it).
 */
export function sharedSessionStore(source, file) {
  const next = source.replace(/^(\s*store:\s*)['"]memory['"]/m, "$1'redis'");
  if (next === source) throw new Error(`${file} has no \`store: 'memory'\` to replace. Did the session options move? Update scripts/starters-build.mjs.`);
  return next;
}

/** Starters that configure sessions, and the file that holds the options. */
const SESSION_FILE = { saas: 'app/lib/session-options.ts' };

/**
 * Adds `security: 'strict'` to a pledge config (replacing an existing
 * `security:` setting).
 */
export function makeStrict(source) {
  if (/^\s*security:\s*['"][a-z]+['"],?/m.test(source)) return source.replace(/^(\s*)security:\s*['"][a-z]+['"],?/m, "$1security: 'strict',");
  if (!/defineConfig\(\{/.test(source)) throw new Error('pledge config has no defineConfig({ … }) to make strict');
  return source.replace(/defineConfig\(\{/, "defineConfig({\n  security: 'strict',");
}

/**
 * Per-route budget check from pledgepack's manifest (CONTRACT-V3 §4): the
 * route's brotli client JS against the configured or default budget.
 */
export function budgetProblems(manifest, budgets = {}) {
  const problems = [];
  const routes = Array.isArray(manifest?.routes) ? manifest.routes : [];
  // Nothing to measure would otherwise read as everything within its budget.
  if (routes.length === 0) problems.push('the manifest lists no routes');
  const rows = [];
  for (const r of routes) {
    if (typeof r?.path !== 'string') continue;
    const bytes = r.js_transfer?.brotli ?? r.js_bytes;
    if (!Number.isFinite(bytes)) {
      problems.push(`${r.path}: manifest has no client JS size`);
      continue;
    }
    const budget = budgets[r.path] ?? DEFAULT_BUDGET;
    rows.push({ path: r.path, bytes, budget });
    if (bytes > budget) problems.push(`${r.path}: ${bytes} B brotli > ${budget} B budget`);
  }
  return { problems, rows };
}

function run(cmd, cmdArgs, cwd, { env = {}, capture = false } = {}) {
  return new Promise((res, rej) => {
    const child = spawn(cmd, cmdArgs, { cwd, env: { ...process.env, ...env }, shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const onData = (d) => {
      out += d;
      if (!capture) process.stdout.write(d);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', rej);
    child.on('close', (code) => (code === 0 ? res(out) : rej(Object.assign(new Error(`${cmd} ${cmdArgs.join(' ')} exited ${code}`), { output: out }))));
  });
}

function pack(dir, tool = 'npm') {
  const out = execSync(`${tool} pack --pack-destination .`, { cwd: dir, encoding: 'utf8' }).trim().split('\n').pop().trim();
  const tgz = join(dir, basename(out));
  if (!existsSync(tgz)) throw new Error(`${tool} pack did not produce ${out} in ${dir}`);
  return tgz;
}

const fileSpec = (p) => `file:${p.replace(/\\/g, '/')}`;

async function main() {
  const binary = process.env.PLEDGEPACK_BINARY;
  if (!binary || !existsSync(binary)) throw new Error('Set PLEDGEPACK_BINARY to the pledgepack binary (>= 0.5.0)');
  const createAppBin = join(repoRoot, 'packages/create-pledge-app/bin/create-pledge-app.js');
  if (!existsSync(join(repoRoot, 'packages/cli/dist/bin.js'))) throw new Error('packages/cli/dist missing — run `pnpm build:packages` first');

  const templates = discoverTemplates().filter((t) => !only || only.includes(t));
  if (!templates.length) throw new Error('no starter templates found');
  const workDir = mkdtempSync(join(tmpdir(), 'pledge-starters-'));
  console.log(`Starters: ${templates.join(', ')}\nWorkspace: ${workDir}\n`);

  // ── Pack the published artifacts ────────────────────────────────────────
  const tarballs = [];
  const cpaTgz = pack(join(repoRoot, 'packages/create-pledge-app'));
  tarballs.push(cpaTgz);
  const cliPkgPath = join(repoRoot, 'packages/cli/package.json');
  const cliPkgRaw = readFileSync(cliPkgPath, 'utf8');
  let cliTgz;
  try {
    const cliPkg = JSON.parse(cliPkgRaw);
    cliPkg.dependencies['create-pledge-app'] = fileSpec(cpaTgz);
    writeFileSync(cliPkgPath, JSON.stringify(cliPkg, null, 2) + '\n');
    cliTgz = pack(join(repoRoot, 'packages/cli'));
  } finally {
    writeFileSync(cliPkgPath, cliPkgRaw);
  }
  tarballs.push(cliTgz);

  const results = [];
  try {
    for (const template of templates) {
      console.log(`\n\x1b[1m── ${template} ──\x1b[0m`);
      const result = { template, ok: false, problems: [], rows: [] };
      results.push(result);
      try {
        const name = `starter-${template}`;
        await run('node', [createAppBin, name, '--template', template, '--framework', 'react', '--no-install'], workDir, { capture: true });
        const appDir = join(workDir, name);

        const configPath = ['ts', 'js', 'mjs'].map((e) => join(appDir, `pledge.config.${e}`)).find(existsSync);
        if (!configPath) throw new Error('scaffolded app has no pledge config');
        writeFileSync(configPath, makeStrict(readFileSync(configPath, 'utf8')));
        if (SESSION_FILE[template]) {
          const sessionPath = join(appDir, SESSION_FILE[template]);
          writeFileSync(sessionPath, sharedSessionStore(readFileSync(sessionPath, 'utf8'), SESSION_FILE[template]));
        }

        const pkgPath = join(appDir, 'package.json');
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
        // The only framework package: the toolkit and secrets ship inside it.
        pkg.dependencies.pledgestack = fileSpec(cliTgz);
        writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));

        // Until the pledgepack that pledgestack asks for is on npm; its binary is replaced below anyway.
        if (process.env.PLEDGEPACK_RANGE) {
          const workspace = join(appDir, 'pnpm-workspace.yaml');
          writeFileSync(workspace, `${existsSync(workspace) ? readFileSync(workspace, 'utf8') : ''}overrides:\n  pledgepack: '${process.env.PLEDGEPACK_RANGE}'\n`);
        }
        await run('pnpm', ['install', '--prefer-offline', '--config.confirmModulesPurge=false'], appDir, { capture: true });
        const destDir = join(appDir, 'node_modules', 'pledgepack', 'bin', `${platform()}-${arch()}`);
        mkdirSync(destDir, { recursive: true });
        copyFileSync(binary, join(destDir, platform() === 'win32' ? 'pledge.exe' : 'pledge'));

        const out = await run('node', [join(appDir, 'node_modules/pledgestack/dist/bin.js'), 'build'], appDir, {
          capture: true,
          // Throwaway secrets for this build only (strict mode requires them).
          env: { NODE_ENV: 'production', PLEDGE_SECRET: randomBytes(32).toString('hex'), PLEDGE_SESSION_SECRET: randomBytes(32).toString('hex') },
        }).catch((err) => {
          process.stdout.write(err.output ?? '');
          throw err;
        });
        const budgetTable = out.split('\n').filter((l) => /Client JS per route|kB \/|JS budget|over budget/.test(l));
        console.log(budgetTable.join('\n'));
        if (!/security preset 'strict'/.test(out)) result.problems.push("pledgepack did not run with the 'strict' preset");
        if (!/all routes within their JS budget/.test(out)) result.problems.push('build did not report all routes within their JS budget');
        const manifestPath = join(appDir, '.pledge', '__pledge_ps_manifest.json');
        if (!existsSync(manifestPath)) result.problems.push('no pledgepack manifest');
        else {
          const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
          if (manifest.schema_version !== 3) result.problems.push(`manifest schema ${manifest.schema_version}, expected 3`);
          const { problems, rows } = budgetProblems(manifest);
          result.problems.push(...problems);
          result.rows = rows;
        }
        if (!existsSync(join(appDir, '.pledge', '__pledge__', 'route-assets.json'))) result.problems.push('no route-assets.json (CONTRACT-V3)');
        result.ok = result.problems.length === 0;
      } catch (err) {
        result.problems.push(err.message);
        // The failed step's own output (pnpm/pledge errors), last lines only.
        if (err.output) console.log(String(err.output).trim().split('\n').slice(-25).map((l) => `    | ${l}`).join('\n'));
      }
      console.log(result.ok ? `  ✓ ${template}: strict build, ${result.rows.length} route(s) within budget` : `  ✗ ${template}: ${result.problems.join('; ')}`);
    }
  } finally {
    for (const t of tarballs) rmSync(t, { force: true });
    if (!keep) rmSync(workDir, { recursive: true, force: true });
  }

  console.log('\nStarter          Routes  Largest (brotli)  Result');
  for (const r of results) {
    const largest = r.rows.reduce((m, x) => Math.max(m, x.bytes), 0);
    console.log(`${r.template.padEnd(16)} ${String(r.rows.length).padStart(6)}  ${(largest / 1000).toFixed(1).padStart(9)} kB      ${r.ok ? 'ok' : 'FAIL'}`);
  }
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    console.error(`\n✗ ${failed.length} starter(s) failed: ${failed.map((r) => r.template).join(', ')}`);
    process.exit(1);
  }
  console.log(`\n✓ All ${results.length} starters build in strict mode within their JS budget`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
