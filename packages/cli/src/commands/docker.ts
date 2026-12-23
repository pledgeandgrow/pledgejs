import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { extname, join, posix } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';

/**
 * `pledge docker` (ROADMAP-2 goal 181): a hardened container image.
 *
 * - Minimal runtime: the final stage is distroless Node (`nonroot` tag) — no
 *   shell, no package manager, no wget/curl for an attacker to use.
 * - Non-root: runs as uid 65532 (`nonroot`); the app files are owned by root,
 *   so the process cannot modify its own code even without a read-only fs.
 * - Read-only root filesystem: the compose file sets `read_only: true` with a
 *   small `/tmp` tmpfs; nothing in the image writes outside `/tmp`, except
 *   in the folders the app may write in (`fs:write:./data`): each is empty in
 *   the image, owned by the app user, and a volume in the compose file.
 * - OS sandbox on: `pledge start` runs under Node's permission model (reads
 *   limited to the app, writes to declared paths); compose drops every Linux
 *   capability and sets `no-new-privileges`, so the default seccomp profile
 *   stays in force.
 * - Healthcheck: exec-form, through the image's own Node (no shell), against
 *   `/health`; `/ready` is for load balancers during shutdown (goal 182).
 */
export interface DockerfileOptions {
  /** Node major version (default: '22'). */
  nodeVersion?: string;
  /** Port to expose (default: 3000) */
  port?: number;
  /** Package manager (default: 'pnpm') */
  packageManager?: 'pnpm' | 'npm' | 'yarn';
  /** Build command (default: 'pledge build') */
  buildCommand?: string;
  /**
   * Start command as a shell string. A shell needs a shell in the image, so
   * this switches the runtime to `alpine` unless `runtime` is set.
   */
  startCommand?: string;
  /** Runtime base: 'distroless' (default, no shell) or 'alpine'. */
  runtime?: 'distroless' | 'alpine';
  /** Include healthcheck (default: true) */
  healthcheck?: boolean;
  /** Healthcheck path (default: '/health') */
  healthcheckPath?: string;
  /** Output path (default: 'Dockerfile') */
  output?: string;
  /** Folders the app keeps files in, see `writableFolders()`. */
  writable?: readonly string[];
}

/**
 * The folders `pledge.config.ts` lets the app write in (`fs:write:<folder>`),
 * relative to the app or absolute. Not the app itself (its code stays
 * read-only in the image), and not single files.
 */
export function writableFolders(capabilities: PledgeConfig['capabilities']): string[] {
  const grants = [...(capabilities?.defaultApp ?? []), ...Object.values(capabilities?.modules ?? {}).flat()];
  const folders = grants
    .filter((c) => c.startsWith('fs:write:'))
    .map((c) => posix.normalize(c.slice('fs:write:'.length)).replace(/\/+$/, ''))
    .filter((p) => p && p !== '.' && !p.startsWith('..') && !/^[A-Za-z]:/.test(p) && /^[\w./-]+$/.test(p) && extname(p) === '');
  return [...new Set(folders)].sort();
}

/** Where a writable folder is in the image, whose working directory is /app. */
const inImage = (folder: string) => posix.resolve('/app', folder);

/** Image that runs the app: distroless Node, non-root tag. */
export function distrolessImage(nodeVersion: string): string {
  return `gcr.io/distroless/nodejs${nodeVersion}-debian12:nonroot`;
}

function healthProbe(port: number, path: string): string {
  return `fetch('http://127.0.0.1:${port}${path}').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))`;
}

export function renderDockerfile(options: DockerfileOptions = {}): string {
  const {
    nodeVersion = '22',
    port = 3000,
    packageManager = 'pnpm',
    buildCommand = 'pledge build',
    healthcheck = true,
    healthcheckPath = '/health',
  } = options;
  const runtime = options.runtime ?? (options.startCommand ? 'alpine' : 'distroless');

  const lockfile = packageManager === 'pnpm' ? 'pnpm-lock.yaml' : packageManager === 'yarn' ? 'yarn.lock' : 'package-lock.json';
  const installCmd = packageManager === 'pnpm' ? 'pnpm install --frozen-lockfile'
    : packageManager === 'yarn' ? 'yarn install --frozen-lockfile'
    : 'npm ci';
  const pruneCmd = packageManager === 'pnpm' ? 'pnpm prune --prod'
    : packageManager === 'yarn' ? 'yarn install --production --frozen-lockfile --ignore-scripts'
    : 'npm prune --omit=dev';
  const runBuild = buildCommand.startsWith('pledge ') ? `npx ${buildCommand}` : buildCommand;

  // The container must listen on the EXPOSEd port and on all interfaces:
  // `pledge start` defaults to port 3000 on `localhost`, which is unreachable
  // from outside the container. `pledge start` resolves the actual server
  // entry from the build output, so no hashed filename is hardcoded.
  const startArgs = ['node_modules/pledgestack/dist/bin.js', 'start', '--port', String(port), '--hostname', '0.0.0.0'];

  const writable = (options.writable ?? []).map(inImage);
  // Empty folders of the app user: a new volume takes over their owner.
  const emptyFolders = writable.length ? `# Empty folders for the files the app keeps.
RUN mkdir -p ${writable.map((p) => `/writable${p}`).join(' ')}
` : '';
  const copyFolders = (user: string) => writable.map((p) => `# The app may write here: mount a volume, or the files are gone with the container.
COPY --from=builder --chown=${user} /writable${p} ${p}
`).join('');

  const builder = `# Generated by PledgeStack CLI (pledge docker) — hardened image, ROADMAP-2 goal 181.
# Build:  docker build -t my-app .
# Run:    docker compose up   (read-only root fs, no capabilities, no-new-privileges)
#   or:   docker run --read-only --tmpfs /tmp:rw,noexec,nosuid,size=64m \\
#           --cap-drop ALL --security-opt no-new-privileges -p ${port}:${port} my-app

# ── Build stage: full toolchain, never shipped ─────────────────────────────
FROM node:${nodeVersion}-bookworm-slim AS builder
WORKDIR /app
${packageManager === 'npm' ? '' : 'RUN corepack enable\n'}COPY package.json ${lockfile} ./
RUN ${installCmd}
COPY . .
ENV NODE_ENV=production
RUN ${runBuild}
# Ship production dependencies only.
RUN ${pruneCmd}
${emptyFolders}`;

  if (runtime === 'alpine') {
    const startCmd = options.startCommand ?? `node ${startArgs.join(' ')}`;
    return `${builder}
# ── Runtime: Alpine (a shell is needed for the custom start command) ──────
FROM node:${nodeVersion}-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PLEDGE_MAINTENANCE_FILE=/tmp/pledge-maintenance.json
COPY --from=builder /app ./
${copyFolders('node:node')}USER node
EXPOSE ${port}
${healthcheck ? `HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \\
  CMD ["node", "-e", ${JSON.stringify(healthProbe(port, healthcheckPath))}]
` : ''}CMD ["sh", "-c", ${JSON.stringify(startCmd)}]
`;
  }

  return `${builder}
# ── Runtime: distroless Node, non-root, no shell ──────────────────────────
FROM ${distrolessImage(nodeVersion)} AS runner
WORKDIR /app
ENV NODE_ENV=production
# Writable only under /tmp (tmpfs) when the root filesystem is read-only.
ENV PLEDGE_MAINTENANCE_FILE=/tmp/pledge-maintenance.json
# Files stay owned by root: the app user can read but never modify its code.
COPY --from=builder /app ./
${copyFolders('65532:65532')}USER 65532:65532
EXPOSE ${port}
${healthcheck ? `HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \\
  CMD ["/nodejs/bin/node", "-e", ${JSON.stringify(healthProbe(port, healthcheckPath))}]
` : ''}# The image's entrypoint is node; pledge start applies the Node permission sandbox.
CMD ${JSON.stringify(startArgs)}
`;
}

export async function generateDockerfile(options: DockerfileOptions = {}): Promise<string> {
  const dockerfile = renderDockerfile(options);
  await writeFile(options.output ?? 'Dockerfile', dockerfile);
  return dockerfile;
}

export const DOCKERIGNORE = `node_modules
.git
.pledge
.pledge-cache
.pledge-maintenance.json
*.md
.env*
coverage
.vscode
`;

/** Also leaves out what the app kept on this machine, such as the development database. */
export function renderDockerIgnore(writable: readonly string[] = []): string {
  return DOCKERIGNORE + writable.filter((p) => !p.startsWith('/')).map((p) => `${p}\n`).join('');
}

export async function generateDockerIgnore(output = '.dockerignore', writable: readonly string[] = []): Promise<void> {
  await writeFile(output, renderDockerIgnore(writable));
}

export function renderDockerCompose(options: { port?: number; imageName?: string; writable?: readonly string[] } = {}): string {
  const { port = 3000, imageName = 'pledgestack-app' } = options;
  const volumes = (options.writable ?? []).map((folder) => ({ name: folder.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, ''), path: inImage(folder) }));
  return `# Generated by PledgeStack CLI (pledge docker compose) — ROADMAP-2 goal 181.
services:
  app:
    image: ${imageName}
    build: .
    ports:
      - "${port}:${port}"
    environment:
      - NODE_ENV=production
    restart: unless-stopped
    # Hardening: read-only root filesystem, a small non-executable /tmp,
    # no Linux capabilities, no privilege escalation.
    read_only: true
    tmpfs:
      - /tmp:rw,noexec,nosuid,size=64m
${volumes.length ? `    # The files the app keeps (fs:write in pledge.config.ts). Back these up.
    volumes:
${volumes.map((v) => `      - ${v.name}:${v.path}\n`).join('')}` : ''}    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    # Graceful shutdown (goal 182): SIGTERM, then in-flight requests and jobs finish.
    stop_signal: SIGTERM
    stop_grace_period: 30s
    healthcheck:
      test: ["CMD", "/nodejs/bin/node", "-e", ${JSON.stringify(healthProbe(port, '/health'))}]
      interval: 30s
      timeout: 5s
      retries: 3
${volumes.length ? `volumes:\n${volumes.map((v) => `  ${v.name}:\n`).join('')}` : ''}`;
}

export async function generateDockerCompose(options: { port?: number; imageName?: string; output?: string; writable?: readonly string[] } = {}): Promise<string> {
  const compose = renderDockerCompose(options);
  await writeFile(options.output ?? 'docker-compose.yml', compose);
  return compose;
}

export interface HardeningFinding {
  rule: string;
  message: string;
}

/** Instructions of the last stage (after its final FROM), continuation lines joined. */
function lastStage(dockerfile: string): { from: string; lines: string[] } {
  const joined = dockerfile.replace(/\\\r?\n/g, ' ').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  let start = -1;
  joined.forEach((l, i) => { if (/^FROM\s/i.test(l)) start = i; });
  return { from: start >= 0 ? joined[start] : '', lines: start >= 0 ? joined.slice(start + 1) : joined };
}

/**
 * Static hardening checks for a Dockerfile (ROADMAP-2 goal 181): minimal
 * base, non-root user, exec-form healthcheck and command, app files not
 * owned by the runtime user, no remote ADD, no secrets baked into ENV/ARG.
 */
export function checkDockerfileHardening(dockerfile: string): HardeningFinding[] {
  const out: HardeningFinding[] = [];
  const { from, lines } = lastStage(dockerfile);
  const image = /^FROM\s+(?:--platform=\S+\s+)?(\S+)/i.exec(from)?.[1] ?? '';
  if (!/^(gcr\.io\/distroless\/|cgr\.dev\/chainguard\/)|-(alpine|slim)(\d|$|-)|:(\S*-)?(alpine|slim)/.test(image)) {
    out.push({ rule: 'minimal-base', message: `final stage FROM ${image || '(none)'} is not a minimal image (distroless, chainguard, -slim or -alpine)` });
  }
  const users = lines.filter((l) => /^USER\s/i.test(l)).map((l) => l.split(/\s+/)[1] ?? '');
  const user = users.at(-1);
  if (!user) out.push({ rule: 'non-root', message: 'final stage has no USER — the process runs as root' });
  else if (/^(root|0)(:|$)/.test(user)) out.push({ rule: 'non-root', message: `final stage runs as ${user}` });
  const hc = lines.filter((l) => /^HEALTHCHECK\s/i.test(l)).at(-1);
  if (!hc || /^HEALTHCHECK\s+NONE/i.test(hc)) out.push({ rule: 'healthcheck', message: 'final stage has no HEALTHCHECK' });
  else if (!/\bCMD\s+\[/.test(hc) && /distroless/.test(image)) out.push({ rule: 'healthcheck', message: 'HEALTHCHECK uses shell form, but the distroless image has no shell' });
  const cmd = lines.filter((l) => /^(CMD|ENTRYPOINT)\s/i.test(l)).at(-1);
  if (!cmd) out.push({ rule: 'exec-form', message: 'final stage has no CMD/ENTRYPOINT' });
  else if (!/^(CMD|ENTRYPOINT)\s+\[/i.test(cmd)) out.push({ rule: 'exec-form', message: `${cmd.split(/\s/)[0]} uses shell form (signals do not reach the app, graceful shutdown breaks)` });
  else if (/distroless/.test(image) && /"(sh|bash|\/bin\/sh)"/.test(cmd)) out.push({ rule: 'exec-form', message: 'CMD runs a shell, but the distroless image has none' });
  for (const l of lines) {
    // The empty folders for the files the app keeps are its own.
    if (/^COPY\s.*--chown=/i.test(l) && !/\s\/writable\/\S+\s/.test(l) && user && l.includes(`--chown=${user.split(':')[0]}`)) {
      out.push({ rule: 'immutable-code', message: `"${l}" makes the app files writable by the runtime user` });
    }
    if (/chmod\s+(-R\s+)?[0-7]?7[0-7]7/.test(l)) out.push({ rule: 'immutable-code', message: `"${l}" makes files world-writable` });
  }
  for (const l of dockerfile.split(/\r?\n/).map((x) => x.trim())) {
    if (/^ADD\s+(--\S+\s+)*https?:/i.test(l)) out.push({ rule: 'no-remote-add', message: `"${l}" downloads at build time without a checksum` });
    const env = /^(ENV|ARG)\s+([A-Za-z_][A-Za-z0-9_]*)[=\s]+(\S.*)$/i.exec(l);
    if (env && /(SECRET|TOKEN|PASSWORD|PRIVATE|API_?KEY|ACCESS_?KEY|CREDENTIAL)/i.test(env[2]) && !/^\$\{?/.test(env[3])) {
      out.push({ rule: 'no-baked-secrets', message: `${env[1]} ${env[2]} bakes a secret into the image` });
    }
  }
  return out;
}

/** Runtime hardening of a compose service (read-only root fs, no capabilities, no-new-privileges). */
export function checkComposeHardening(compose: string): HardeningFinding[] {
  const out: HardeningFinding[] = [];
  if (!/^\s*read_only:\s*true\s*$/m.test(compose)) out.push({ rule: 'read-only', message: 'service is not read_only: true' });
  if (!/cap_drop:\s*\r?\n\s*-\s*ALL\b/.test(compose)) out.push({ rule: 'cap-drop', message: 'service does not drop ALL capabilities' });
  if (!/no-new-privileges(:true)?/.test(compose)) out.push({ rule: 'no-new-privileges', message: 'service allows privilege escalation (no-new-privileges unset)' });
  if (/^\s*privileged:\s*true/m.test(compose)) out.push({ rule: 'privileged', message: 'service is privileged' });
  return out;
}

/** `pledge docker check`: prints findings for ./Dockerfile and ./docker-compose.yml; false when any. */
export function dockerCheckCommand(dir: string, log: (line: string) => void = (l) => console.log(l)): boolean {
  const findings: Array<HardeningFinding & { file: string }> = [];
  const dockerfile = join(dir, 'Dockerfile');
  if (!existsSync(dockerfile)) {
    log('  ✗ no Dockerfile — run `pledge docker`');
    return false;
  }
  findings.push(...checkDockerfileHardening(readFileSync(dockerfile, 'utf8')).map((f) => ({ ...f, file: 'Dockerfile' })));
  for (const name of ['docker-compose.yml', 'compose.yml', 'compose.yaml', 'docker-compose.yaml']) {
    const p = join(dir, name);
    if (existsSync(p)) findings.push(...checkComposeHardening(readFileSync(p, 'utf8')).map((f) => ({ ...f, file: name })));
  }
  for (const f of findings) log(`  ✗ ${f.file} [${f.rule}] ${f.message}`);
  if (!findings.length) log('  ✓ container hardening checks pass');
  return findings.length === 0;
}
