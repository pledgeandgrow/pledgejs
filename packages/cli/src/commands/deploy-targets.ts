/**
 * `pledge deploy init --target <t>` (ROADMAP-2 goal 188): self-hosting
 * templates for each deploy target. Every template starts the same thing —
 * `pledge start` on the Node server, listening on all interfaces — probes
 * `/health` (liveness) and `/ready` (readiness, 503 while draining), sends
 * SIGTERM and allows 30 s for the graceful shutdown (goal 182).
 *
 *   node      systemd unit (hardened) behind a reverse proxy
 *   docker    Dockerfile + compose (hardened, goal 181)
 *   procfile  generic PaaS Procfile (Heroku-style buildpacks, Dokku, Scalingo…)
 *   render    render.yaml Blueprint
 *   fly       fly.toml (rolling deploys, checks on /ready)
 *   helm      Helm chart: non-root, read-only root fs, probes, PDB
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { renderDockerCompose, renderDockerfile, renderDockerIgnore } from './docker';

export const DEPLOY_TARGETS = ['node', 'docker', 'procfile', 'render', 'fly', 'helm'] as const;
export type DeployTargetName = (typeof DEPLOY_TARGETS)[number];

export interface DeployTargetOptions {
  /** App name (DNS-safe; default 'pledge-app'). */
  name?: string;
  /** Container/listen port (default 3000). */
  port?: number;
  /** Folders the app keeps files in (`writableFolders()` in docker.ts). */
  writable?: readonly string[];
}

/** The start command every target runs (`$PORT` is substituted by the platform). */
export const START_ARGS = ['node_modules/pledgestack/dist/bin.js', 'start'] as const;

function dnsName(name: string): string {
  const n = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  return n || 'pledge-app';
}

export function renderDeployTarget(target: DeployTargetName, opts: DeployTargetOptions = {}): Record<string, string> {
  const name = dnsName(opts.name ?? 'pledge-app');
  const port = opts.port ?? 3000;
  switch (target) {
    case 'node':
      return {
        [`deploy/${name}.service`]: `# systemd unit for ${name} (pledge deploy init --target node, ROADMAP-2 goal 188).
# Install: copy the built app to /srv/${name}, then
#   sudo cp deploy/${name}.service /etc/systemd/system/ && sudo systemctl enable --now ${name}
# The system is read-only for the app. Files it keeps (a SQLite database, uploads) go
# to /var/lib/${name}: set SQLITE_PATH=/var/lib/${name}/app.db in /etc/${name}/env, and add
# 'fs:write:/var/lib/${name}' to capabilities.defaultApp in pledge.config.ts before you build.
# Put a TLS-terminating reverse proxy (Caddy, nginx) in front of 127.0.0.1:${port}.
[Unit]
Description=${name} (PledgeStack)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/srv/${name}
Environment=NODE_ENV=production
Environment=PORT=${port}
EnvironmentFile=-/etc/${name}/env
ExecStart=/usr/bin/node ${START_ARGS.join(' ')} --port ${port} --hostname 127.0.0.1
# Graceful shutdown: SIGTERM, readiness 503, in-flight requests and jobs finish.
KillSignal=SIGTERM
TimeoutStopSec=30
Restart=on-failure
RestartSec=2
# Hardening: a throwaway unprivileged user, read-only system, no privilege gain.
DynamicUser=yes
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
CapabilityBoundingSet=
AmbientCapabilities=
SystemCallFilter=@system-service
StateDirectory=${name}
Environment=PLEDGE_MAINTENANCE_FILE=/var/lib/${name}/maintenance.json

[Install]
WantedBy=multi-user.target
`,
      };
    case 'docker':
      return {
        Dockerfile: renderDockerfile({ port, writable: opts.writable }),
        'docker-compose.yml': renderDockerCompose({ port, imageName: name, writable: opts.writable }),
        '.dockerignore': renderDockerIgnore(opts.writable),
      };
    case 'procfile':
      return {
        Procfile: `web: node ${START_ARGS.join(' ')} --port $PORT --hostname 0.0.0.0\n`,
      };
    case 'render':
      return {
        'render.yaml': `# Render Blueprint (pledge deploy init --target render, ROADMAP-2 goal 188).
services:
  - type: web
    name: ${name}
    runtime: node
    plan: starter
    buildCommand: corepack enable && pnpm install --frozen-lockfile && pnpm exec pledge build
    startCommand: node ${START_ARGS.join(' ')} --port $PORT --hostname 0.0.0.0
    healthCheckPath: /ready
    envVars:
      - key: NODE_ENV
        value: production
      - key: PLEDGE_SESSION_SECRET
        generateValue: true
      - key: PLEDGE_SHUTDOWN_DRAIN_MS
        value: "5000"
`,
      };
    case 'fly':
      return {
        'fly.toml': `# Fly.io app (pledge deploy init --target fly, ROADMAP-2 goal 188).
# Builds the hardened Dockerfile from \`pledge docker\`.
app = "${name}"
kill_signal = "SIGTERM"
kill_timeout = "30s"

[build]
  dockerfile = "Dockerfile"

[env]
  NODE_ENV = "production"
  PLEDGE_SHUTDOWN_DRAIN_MS = "5000"

[deploy]
  strategy = "rolling"

[http_service]
  internal_port = ${port}
  force_https = true
  auto_stop_machines = "off"
  min_machines_running = 2

  [[http_service.checks]]
    grace_period = "10s"
    interval = "15s"
    method = "GET"
    path = "/ready"
    timeout = "5s"
`,
        ...renderDeployTarget('docker', opts),
      };
    case 'helm': {
      const base = `deploy/helm/${name}`;
      return {
        [`${base}/Chart.yaml`]: `apiVersion: v2
name: ${name}
description: PledgeStack app (pledge deploy init --target helm, ROADMAP-2 goal 188)
type: application
version: 0.1.0
appVersion: "1.0.0"
`,
        [`${base}/values.yaml`]: `image:
  repository: ${name}
  tag: latest
  pullPolicy: IfNotPresent
replicaCount: 2
port: ${port}
# Secrets come from an existing Secret (never from values).
envFromSecret: ${name}-env
resources:
  requests: { cpu: 100m, memory: 192Mi }
  limits: { memory: 512Mi }
`,
        [`${base}/templates/deployment.yaml`]: `apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ .Chart.Name }}
  labels: { app.kubernetes.io/name: {{ .Chart.Name }} }
spec:
  replicas: {{ .Values.replicaCount }}
  strategy:
    type: RollingUpdate
    rollingUpdate: { maxUnavailable: 0, maxSurge: 1 }
  selector:
    matchLabels: { app.kubernetes.io/name: {{ .Chart.Name }} }
  template:
    metadata:
      labels: { app.kubernetes.io/name: {{ .Chart.Name }} }
    spec:
      automountServiceAccountToken: false
      terminationGracePeriodSeconds: 30
      securityContext:
        runAsNonRoot: true
        runAsUser: 65532
        runAsGroup: 65532
        seccompProfile: { type: RuntimeDefault }
      containers:
        - name: app
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          ports:
            - { name: http, containerPort: {{ .Values.port }} }
          env:
            - { name: NODE_ENV, value: production }
            - { name: PLEDGE_SHUTDOWN_DRAIN_MS, value: "5000" }
            - { name: PLEDGE_INSTANCES, value: "{{ .Values.replicaCount }}" }
          envFrom:
            - secretRef: { name: {{ .Values.envFromSecret }} }
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: { drop: [ALL] }
          livenessProbe:
            httpGet: { path: /health, port: http }
            periodSeconds: 15
          readinessProbe:
            httpGet: { path: /ready, port: http }
            periodSeconds: 5
          resources: {{- toYaml .Values.resources | nindent 12 }}
          volumeMounts:
            - { name: tmp, mountPath: /tmp }
      volumes:
        - name: tmp
          emptyDir: { medium: Memory, sizeLimit: 64Mi }
`,
        [`${base}/templates/service.yaml`]: `apiVersion: v1
kind: Service
metadata:
  name: {{ .Chart.Name }}
spec:
  selector: { app.kubernetes.io/name: {{ .Chart.Name }} }
  ports:
    - { name: http, port: 80, targetPort: http }
`,
        [`${base}/templates/pdb.yaml`]: `apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: {{ .Chart.Name }}
spec:
  minAvailable: 1
  selector:
    matchLabels: { app.kubernetes.io/name: {{ .Chart.Name }} }
`,
      };
    }
  }
}

/** Writes a target's files under `dir`; refuses to overwrite unless `force`. Returns the paths written. */
export function writeDeployTarget(dir: string, target: string, opts: DeployTargetOptions & { force?: boolean } = {}): string[] {
  if (!(DEPLOY_TARGETS as readonly string[]).includes(target)) {
    throw new Error(`unknown deploy target "${target}" — one of: ${DEPLOY_TARGETS.join(', ')}`);
  }
  const files = renderDeployTarget(target as DeployTargetName, opts);
  const existing = Object.keys(files).filter((f) => existsSync(join(dir, f)));
  if (existing.length && !opts.force) throw new Error(`would overwrite ${existing.join(', ')} (use --force)`);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return Object.keys(files);
}
