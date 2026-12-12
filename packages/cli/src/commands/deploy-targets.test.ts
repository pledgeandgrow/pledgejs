/**
 * ROADMAP-2 goal 188: deploy-target templates. The runnable smoke test is
 * scripts/deploy-targets-smoke.mjs (builds a starter and runs each target's
 * start command); these checks keep the templates consistent in `pnpm test`.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkComposeHardening, checkDockerfileHardening } from './docker';
import { DEPLOY_TARGETS, renderDeployTarget, writeDeployTarget } from './deploy-targets';

describe('goal 188: deploy targets', () => {
  it('every target starts pledge start on all interfaces (or behind a proxy) with the probes and SIGTERM', () => {
    const node = renderDeployTarget('node', { name: 'Shop App!', port: 8080 });
    const unit = node['deploy/shop-app.service'];
    expect(unit).toMatch(/^ExecStart=\/usr\/bin\/node node_modules\/pledgestack\/dist\/bin\.js start --port 8080 --hostname 127\.0\.0\.1$/m);
    for (const k of ['KillSignal=SIGTERM', 'NoNewPrivileges=yes', 'ProtectSystem=strict', 'DynamicUser=yes', 'CapabilityBoundingSet=']) expect(unit).toContain(k);

    expect(renderDeployTarget('procfile').Procfile).toBe('web: node node_modules/pledgestack/dist/bin.js start --port $PORT --hostname 0.0.0.0\n');
    expect(renderDeployTarget('render')['render.yaml']).toMatch(/startCommand: node node_modules\/pledgestack\/dist\/bin\.js start --port \$PORT --hostname 0\.0\.0\.0\n\s+healthCheckPath: \/ready/);

    const fly = renderDeployTarget('fly', { port: 8080 });
    expect(fly['fly.toml']).toContain('internal_port = 8080');
    expect(fly['fly.toml']).toContain('kill_signal = "SIGTERM"');
    expect(fly['fly.toml']).toContain('path = "/ready"');
    expect(fly.Dockerfile).toContain('EXPOSE 8080');
  });

  it('docker and fly ship the hardened Dockerfile and compose', () => {
    for (const t of ['docker', 'fly'] as const) {
      const files = renderDeployTarget(t);
      expect(checkDockerfileHardening(files.Dockerfile)).toEqual([]);
      expect(checkComposeHardening(files['docker-compose.yml'])).toEqual([]);
    }
  });

  it('the Helm chart is non-root, read-only, capability-free, with probes, rolling updates and a PDB', () => {
    const files = renderDeployTarget('helm', { name: 'portal' });
    const d = files['deploy/helm/portal/templates/deployment.yaml'];
    for (const needle of ['runAsNonRoot: true', 'runAsUser: 65532', 'readOnlyRootFilesystem: true', 'allowPrivilegeEscalation: false', 'drop: [ALL]', 'type: RuntimeDefault', 'path: /health', 'path: /ready', 'maxUnavailable: 0', 'terminationGracePeriodSeconds: 30', 'automountServiceAccountToken: false', 'mountPath: /tmp']) {
      expect(d).toContain(needle);
    }
    expect(files['deploy/helm/portal/templates/pdb.yaml']).toContain('minAvailable: 1');
    expect(files['deploy/helm/portal/values.yaml']).not.toMatch(/^\s*(secret|password|token|apiKey):/im);
  });

  it('writeDeployTarget writes the files, refuses to overwrite without force and rejects unknown targets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-deploy-init-'));
    try {
      expect(writeDeployTarget(dir, 'procfile')).toEqual(['Procfile']);
      expect(readFileSync(join(dir, 'Procfile'), 'utf8')).toContain('$PORT');
      expect(() => writeDeployTarget(dir, 'procfile')).toThrow(/would overwrite Procfile/);
      expect(writeDeployTarget(dir, 'procfile', { force: true })).toEqual(['Procfile']);
      expect(() => writeDeployTarget(dir, 'heroku')).toThrow(/unknown deploy target/);
      expect([...DEPLOY_TARGETS]).toEqual(['node', 'docker', 'procfile', 'render', 'fly', 'helm']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
