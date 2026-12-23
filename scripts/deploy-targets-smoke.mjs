#!/usr/bin/env node
/**
 * Deploy-target smoke tests (ROADMAP-2 goal 188). Scaffolds the default
 * starter (public pages; DEPLOY_SMOKE_STARTER overrides), builds it through
 * pledgepack, writes every target's template with
 * `pledge deploy init --target <t>` and checks each one:
 *
 *   node      runs the systemd unit's ExecStart                → served + probes
 *   procfile  runs the Procfile's `web:` command with $PORT     → served + probes
 *   render    runs render.yaml's startCommand, checks healthCheckPath
 *   docker    `pledge docker check` (hardening); building/running the image
 *             needs the base images locally (PLEDGE_DOCKER_TESTS=1), else skipped
 *   fly       fly.toml agrees with the Dockerfile (port, SIGTERM, /ready check
 *             that the running app answers); deploying needs a Fly account
 *   helm      chart renders the hardening (non-root, read-only root fs, no
 *             capabilities, probes on /health and /ready that the running app
 *             answers); installing needs a cluster
 *
 * Usage: PLEDGEPACK_BINARY=… node scripts/deploy-targets-smoke.mjs [--keep]
 * Ports: DEPLOY_SMOKE_PORT (default 4200) .. +2.
 */
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildStarter, cleanup, E2eFailure, fail, pledge, requireBuiltWorkspace, scaffoldStarter, stopTree } from './starter-fixture.mjs';

const keep = process.argv.includes('--keep');
const BASE_PORT = Number(process.env.DEPLOY_SMOKE_PORT ?? 4200);
const results = [];

function record(target, status, detail) {
  results.push({ target, status, detail });
  console.log(`  ${status === 'pass' ? '✓' : status === 'skip' ? '•' : '✗'} ${target}: ${detail}`);
}

/** Splits a command line the way a POSIX shell would for these simple templates ($PORT expanded). */
function argv(command, port) {
  const words = command.replace(/\$PORT\b/g, String(port)).trim().split(/\s+/);
  if (words[0] === 'node' || words[0] === '/usr/bin/node') words[0] = process.execPath;
  return words;
}

async function waitFor(url, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script spawned
    const r = await fetch(url).catch(() => null);
    if (r) return r;
    await new Promise((res) => setTimeout(res, 200));
  }
  return null;
}

/** Runs a target's start command in the app dir, checks the probes and a page, then stops it with SIGTERM. */
async function runTarget(dir, target, command, port, extraPaths = []) {
  const [exe, ...args] = argv(command, port);
  const child = spawn(exe, args, {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'production', PORT: String(port), PLEDGE_SECRET: 'x'.repeat(64) },
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  try {
    if (!(await waitFor(`${base}/health`))) fail(`${target}: server did not start\n${log.slice(-3000)}`);
    for (const path of ['/health', '/ready', '/', ...extraPaths]) {
      // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this script spawned
      const r = await fetch(`${base}${path}`);
      if (r.status !== 200) fail(`${target}: GET ${path} → ${r.status}\n${log.slice(-3000)}`);
    }
    if (!log.includes('Sandbox: Node permission model')) fail(`${target}: pledge start did not start its sandbox\n${log.slice(-3000)}`);
  } finally {
    // SIGTERM is what every platform sends; on Windows Node can only terminate.
    if (process.platform === 'win32') await stopTree(child);
    else child.kill('SIGTERM');
    const code = await new Promise((res) => {
      if (child.exitCode !== null || child.signalCode !== null) return res(child.exitCode ?? child.signalCode);
      const t = setTimeout(() => { child.kill('SIGKILL'); res('killed'); }, 15000);
      child.once('exit', (c, sig) => { clearTimeout(t); res(c ?? sig); });
    });
    if (process.platform !== 'win32' && code !== 0) fail(`${target}: expected a clean exit after SIGTERM, got ${code}\n${log.slice(-2000)}`);
  }
}

let dir;
let failed = false;
try {
  requireBuiltWorkspace();
  console.log('\nDeploy-target smoke tests (ROADMAP-2 goal 188)\n');
  dir = await scaffoldStarter(process.env.DEPLOY_SMOKE_STARTER ?? 'default');
  buildStarter(dir);

  for (const target of ['node', 'procfile', 'render', 'fly', 'helm']) {
    const r = pledge(dir, ['deploy', 'init', '--target', target, '--force']);
    if (r.status !== 0) fail(`pledge deploy init --target ${target} failed`);
  }
  const name = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name;
  const read = (rel) => readFileSync(join(dir, rel), 'utf8');

  // node: systemd unit.
  const unit = read(`deploy/${name}.service`);
  const execStart = /^ExecStart=(.+)$/m.exec(unit)?.[1];
  if (!execStart || !/KillSignal=SIGTERM/.test(unit) || !/NoNewPrivileges=yes/.test(unit) || !/ProtectSystem=strict/.test(unit)) fail('node: unit lacks ExecStart or hardening');
  const unitPort = Number(/--port (\d+)/.exec(execStart)[1]);
  await runTarget(dir, 'node', execStart.replace(`--port ${unitPort}`, `--port ${BASE_PORT}`), BASE_PORT);
  record('node (systemd)', 'pass', `ExecStart served /health, /ready and / on :${BASE_PORT}; SIGTERM stop`);

  // procfile.
  const web = /^web:\s*(.+)$/m.exec(read('Procfile'))?.[1];
  if (!web || !web.includes('$PORT')) fail('procfile: no web process on $PORT');
  await runTarget(dir, 'procfile', web, BASE_PORT + 1);
  record('procfile (generic PaaS)', 'pass', `web: served /health, /ready and / on $PORT=${BASE_PORT + 1}`);

  // render.
  const render = read('render.yaml');
  const startCommand = /startCommand:\s*(.+)$/m.exec(render)?.[1];
  const healthCheckPath = /healthCheckPath:\s*(\S+)/.exec(render)?.[1];
  if (!startCommand || healthCheckPath !== '/ready') fail('render: startCommand/healthCheckPath missing');
  await runTarget(dir, 'render', startCommand, BASE_PORT + 2, [healthCheckPath]);
  record('render (Blueprint)', 'pass', `startCommand served ${healthCheckPath} on $PORT=${BASE_PORT + 2}; deploying needs a Render account`);

  // docker.
  const check = pledge(dir, ['docker', 'check']);
  if (check.status !== 0) fail('docker: pledge docker check failed');
  const dockerfile = read('Dockerfile');
  const runtimeImage = /^FROM (\S+) AS runner$/m.exec(dockerfile)?.[1];
  const builderImage = /^FROM (\S+) AS builder$/m.exec(dockerfile)?.[1];
  const haveImages = process.env.PLEDGE_DOCKER_TESTS === '1'
    && [runtimeImage, builderImage].every((img) => spawnSync('docker', ['image', 'inspect', img], { stdio: 'ignore' }).status === 0);
  if (haveImages) {
    // Building needs the npm registry; only attempted when explicitly enabled.
    const b = spawnSync('docker', ['build', '--pull=false', '-t', `${name}:smoke`, dir], { stdio: 'inherit' });
    if (b.status !== 0) fail('docker: image build failed');
    record('docker', 'pass', 'hardening checks + image built');
  } else {
    record('docker', 'skip', `hardening checks pass (pledge docker check); image build/run skipped — base images ${runtimeImage}, ${builderImage} not present locally (set PLEDGE_DOCKER_TESTS=1 where they are)`);
  }

  // fly.
  const fly = read('fly.toml');
  const internalPort = Number(/internal_port = (\d+)/.exec(fly)?.[1]);
  const exposed = Number(/^EXPOSE (\d+)$/m.exec(dockerfile)?.[1]);
  if (internalPort !== exposed || !/kill_signal = "SIGTERM"/.test(fly) || !/path = "\/ready"/.test(fly) || !/strategy = "rolling"/.test(fly)) fail('fly: fly.toml disagrees with the Dockerfile or lacks SIGTERM/ready/rolling');
  record('fly', 'skip', `fly.toml consistent with the Dockerfile (port ${internalPort}, SIGTERM, rolling, check /ready — answered by the running app above); deploying needs a Fly.io account`);

  // helm.
  const deployment = read(`deploy/helm/${name}/templates/deployment.yaml`);
  for (const needle of ['runAsNonRoot: true', 'readOnlyRootFilesystem: true', 'allowPrivilegeEscalation: false', 'drop: [ALL]', 'path: /health', 'path: /ready', 'maxUnavailable: 0', 'type: RuntimeDefault']) {
    if (!deployment.includes(needle)) fail(`helm: deployment.yaml lacks ${needle}`);
  }
  record('helm', 'skip', 'chart carries non-root, read-only root fs, no capabilities, seccomp, /health + /ready probes (answered by the running app above); helm/kubectl and a cluster are not available here');
  console.log(`\n✓ deploy-target smoke: ${results.filter((r) => r.status === 'pass').length} run locally, ${results.filter((r) => r.status === 'skip').length} config-checked only\n`);
} catch (err) {
  failed = true;
  console.error(`\n✗ ${err instanceof E2eFailure ? err.message : err?.stack ?? err}\n`);
} finally {
  cleanup(dir, keep);
}
process.exit(failed ? 1 : 0);
