/**
 * ROADMAP-2 goal 181: the image `pledge docker` generates is hardened —
 * distroless (minimal) base, non-root, exec-form healthcheck and command,
 * code owned by root — and the compose file runs it with a read-only root
 * filesystem, no capabilities and no-new-privileges.
 *
 * The container test at the end needs Docker and the distroless base image
 * already present locally (it never pulls); it is skipped otherwise.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkComposeHardening, checkDockerfileHardening, distrolessImage, dockerCheckCommand, renderDockerCompose, renderDockerfile,
} from './docker';

const rules = (f: Array<{ rule: string }>) => f.map((x) => x.rule).sort();

describe('goal 181: hardened Dockerfile', () => {
  it('the generated Dockerfile passes every hardening check', () => {
    const df = renderDockerfile();
    expect(checkDockerfileHardening(df)).toEqual([]);
    expect(df).toContain(`FROM ${distrolessImage('22')} AS runner`);
    expect(df).toContain('USER 65532:65532');
    expect(df).toMatch(/HEALTHCHECK[^\n]*\\\n\s+CMD \["\/nodejs\/bin\/node", "-e", "fetch\('http:\/\/127\.0\.0\.1:3000\/health'\)/);
    expect(df).toContain('CMD ["node_modules/pledgestack/dist/bin.js","start","--port","3000","--hostname","0.0.0.0"]');
    // Build tools never reach the runtime stage; dev dependencies are pruned.
    expect(df).toContain('RUN pnpm prune --prod');
    expect(df.split('AS runner')[1]).not.toMatch(/corepack|pnpm install|apk|apt-get/);
    // Code is not writable by the runtime user.
    expect(df.split('AS runner')[1]).not.toContain('--chown');
  });

  it('npm and yarn variants and a custom port pass too', () => {
    for (const packageManager of ['npm', 'yarn'] as const) {
      expect(checkDockerfileHardening(renderDockerfile({ packageManager, port: 8080 }))).toEqual([]);
    }
    expect(renderDockerfile({ packageManager: 'npm' })).toContain('RUN npm prune --omit=dev');
  });

  it('a custom shell start command switches to alpine (a shell is needed) and stays non-root', () => {
    const df = renderDockerfile({ startCommand: 'node server.js' });
    expect(df).toContain('FROM node:22-alpine AS runner');
    expect(df).toContain('USER node');
    // `sh -c` is allowed on alpine (it has a shell); it is flagged only on distroless.
    expect(checkDockerfileHardening(df)).toEqual([]);
  });

  it('flags each weakness in a hand-written Dockerfile', () => {
    const bad = [
      'FROM node:22 AS runner',
      'ADD https://example.com/tool.tgz /opt/',
      'ENV API_KEY=sk_live_123',
      'COPY --chown=app:app . .',
      'RUN chmod -R 777 /app',
      'CMD npx pledge start',
    ].join('\n');
    expect(rules(checkDockerfileHardening(bad))).toEqual(
      ['exec-form', 'healthcheck', 'immutable-code', 'minimal-base', 'no-baked-secrets', 'no-remote-add', 'non-root'].sort(),
    );
    expect(rules(checkDockerfileHardening('FROM gcr.io/distroless/nodejs22-debian12\nUSER root\nHEALTHCHECK CMD wget -q localhost\nCMD ["sh","-c","x"]'))).toEqual(
      ['exec-form', 'healthcheck', 'non-root'],
    );
    expect(rules(checkDockerfileHardening('FROM node:22-slim\nUSER 1000\nCOPY --chown=1000 . .\nHEALTHCHECK CMD ["node","h.js"]\nCMD ["node","s.js"]'))).toEqual(['immutable-code']);
  });

  it('only the last stage is the runtime: build-stage root steps are fine', () => {
    const df = 'FROM node:22 AS build\nRUN apt-get update\nFROM gcr.io/distroless/nodejs22-debian12:nonroot\nUSER nonroot\nHEALTHCHECK CMD ["/nodejs/bin/node","h.js"]\nCMD ["s.js"]';
    expect(checkDockerfileHardening(df)).toEqual([]);
  });
});

describe('goal 181: read-only, unprivileged runtime (compose)', () => {
  it('the generated compose file is read-only with no capabilities and no-new-privileges', () => {
    const compose = renderDockerCompose({ port: 8080 });
    expect(checkComposeHardening(compose)).toEqual([]);
    expect(compose).toContain('read_only: true');
    expect(compose).toContain('- /tmp:rw,noexec,nosuid,size=64m');
    expect(compose).toContain('stop_grace_period: 30s');
  });

  it('flags a compose service without the hardening', () => {
    expect(rules(checkComposeHardening('services:\n  app:\n    image: x\n    privileged: true\n'))).toEqual(['cap-drop', 'no-new-privileges', 'privileged', 'read-only']);
  });

  it('`pledge docker check` passes on generated files and fails on the legacy template', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-docker-check-'));
    try {
      const log: string[] = [];
      writeFileSync(join(dir, 'Dockerfile'), renderDockerfile());
      writeFileSync(join(dir, 'docker-compose.yml'), renderDockerCompose());
      expect(dockerCheckCommand(dir, (l) => log.push(l))).toBe(true);
      writeFileSync(join(dir, 'Dockerfile'), 'FROM node:20-alpine\nCMD ["sh", "-c", "npx pledge start"]\n');
      writeFileSync(join(dir, 'docker-compose.yml'), 'services:\n  app:\n    build: .\n');
      expect(dockerCheckCommand(dir, (l) => log.push(l))).toBe(false);
      expect(log.join('\n')).toMatch(/\[non-root\]/);
      expect(log.join('\n')).toMatch(/docker-compose\.yml \[read-only\]/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function localImage(image: string): boolean {
  try {
    execFileSync('docker', ['image', 'inspect', image], { stdio: 'ignore', timeout: 15000 });
    return true;
  } catch {
    return false;
  }
}

const RUNTIME_IMAGE = distrolessImage('22');
const haveImage = process.env.PLEDGE_DOCKER_TESTS === '1' && localImage(RUNTIME_IMAGE);

describe('goal 181: container test (needs Docker + the base image locally; never pulls)', () => {
  it.skipIf(!haveImage)('runs read-only as non-root: the root filesystem refuses writes, /tmp accepts them', () => {
    const script = [
      "const fs=require('fs');",
      "let ro='writable'; try{fs.writeFileSync('/app-probe','x')}catch(e){ro=e.code}",
      "fs.writeFileSync('/tmp/ok','x');",
      'console.log(JSON.stringify({ro,uid:process.getuid(),tmp:fs.readFileSync("/tmp/ok","utf8")}))',
    ].join('');
    const out = execFileSync('docker', [
      'run', '--rm', '--pull=never', '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=16m',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--network', 'none',
      RUNTIME_IMAGE, '-e', script,
    ], { encoding: 'utf8', timeout: 60000 });
    expect(JSON.parse(out.trim())).toEqual({ ro: 'EROFS', uid: 65532, tmp: 'x' });
  });
});
