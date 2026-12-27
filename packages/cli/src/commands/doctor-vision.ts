/**
 * ROADMAP goal 89: `pledge doctor` covers the vision — capabilities,
 * secrets, CSP / unsafe opt-outs, session mode, pledgepack version and the
 * production rate-limit store. Each check is a pure-ish function over the
 * config (plus the project files it names) so it can be tested alone.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { listSecurityOptOuts, type PledgeConfig } from 'pledgestack-shared';
import { rateLimitStorePolicy } from 'pledgestack-server';
import { MIN_PLEDGEPACK_VERSION } from 'pledgestack-bundler-pledgepack';
import type { Diagnostic } from './doctor';

const CAT_CAP = 'Capabilities';
const CAT_SECRETS = 'Secrets';
const CAT_CSP = 'CSP & opt-outs';
const CAT_SESSION = 'Sessions';
const CAT_PP = 'PledgePack';
const CAT_RL = 'Rate limiting';

/** Capabilities that widen the attack surface the most. */
const DANGEROUS_GRANTS = new Set(['eval', 'process', 'net', 'fs', 'fs:write']);

/** Declared capability grants vs the defaults (ROADMAP goals 44–47). */
export function checkCapabilities(config: Pick<PledgeConfig, 'capabilities' | 'security' | 'egress'>, diags: Diagnostic[]): void {
  const caps = config.capabilities;
  const strict = config.security === 'strict';
  const defaultApp = caps?.defaultApp ?? (strict ? [] : ['db', 'env', 'net']);
  if (!caps) {
    diags.push({
      level: 'info',
      category: CAT_CAP,
      message: `No capabilities declared — app code gets the ${strict ? 'strict' : 'standard'} default [${defaultApp.join(', ')}], npm packages get []`,
      fix: "Declare `capabilities` in pledge.config.ts (net:<host>, fs:write:<path>, …) so the egress allowlist and sandbox are exact",
    });
  } else {
    diags.push({ level: 'ok', category: CAT_CAP, message: `Capabilities declared (app default [${defaultApp.join(', ')}])` });
  }
  if (defaultApp.includes('net') && !config.egress?.enforce) {
    diags.push({
      level: 'warning',
      category: CAT_CAP,
      message: 'App default includes a bare `net` grant — the runtime egress allowlist is off (any host is reachable)',
      fix: 'Replace `net` with `net:<host>` grants or set egress.enforce: true',
    });
  }
  const pkgDefault = caps?.defaultPackage ?? [];
  if (pkgDefault.length > 0) {
    diags.push({
      level: 'warning',
      category: CAT_CAP,
      message: `npm packages get [${pkgDefault.join(', ')}] by default — every dependency inherits these grants`,
      fix: 'Keep defaultPackage empty and grant per package under capabilities.packages',
    });
  }
  for (const [scope, map] of [['modules', caps?.modules], ['packages', caps?.packages]] as const) {
    for (const [name, grants] of Object.entries(map ?? {})) {
      const risky = grants.filter((g) => DANGEROUS_GRANTS.has(g));
      if (risky.length) {
        diags.push({
          level: 'warning',
          category: CAT_CAP,
          message: `capabilities.${scope}["${name}"] grants broad capability ${risky.join(', ')}`,
          fix: 'Narrow it (net:<host>, fs:write:<path>) or document why it is needed',
        });
      }
    }
  }
}

const SECRET_NAME = /(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|API_?KEY|ACCESS_?KEY|CREDENTIAL|DSN|DATABASE_URL)/i;
const PUBLIC_PREFIXES = ['PLEDGE_PUBLIC_', 'PUBLIC_'];

function envNames(content: string): string[] {
  const out: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

function sourceFiles(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || !existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) sourceFiles(p, out, depth + 1);
    else if (/\.(tsx?|jsx?|mjs)$/.test(e.name) && !/\.test\./.test(e.name) && statSync(p).size < 512 * 1024) out.push(p);
  }
  return out;
}

/**
 * Secrets (ROADMAP goals 41–43): secret-looking variables must never carry
 * a client-exposed prefix (`PLEDGE_PUBLIC_` / `PUBLIC_`), and server code
 * should read secrets through `secretFromEnv()` (a `Secret` that cannot be
 * logged or serialised) rather than raw `process.env`.
 */
export function checkSecrets(config: Pick<PledgeConfig, 'rootDir' | 'appDir'>, diags: Diagnostic[]): void {
  const root = config.rootDir;
  const exposed: string[] = [];
  for (const f of ['.env', '.env.local', '.env.production', '.env.production.local', '.env.development']) {
    const p = join(root, f);
    if (!existsSync(p)) continue;
    for (const name of envNames(readFileSync(p, 'utf8'))) {
      if (PUBLIC_PREFIXES.some((pre) => name.startsWith(pre)) && SECRET_NAME.test(name)) exposed.push(`${name} (${f})`);
    }
  }
  if (exposed.length) {
    diags.push({
      level: 'error',
      category: CAT_SECRETS,
      message: `Secret-looking variables are client-exposed by their PUBLIC_ prefix: ${exposed.join(', ')}`,
      fix: 'Drop the PUBLIC_/PLEDGE_PUBLIC_ prefix — public variables are inlined into the browser bundle',
    });
  } else {
    diags.push({ level: 'ok', category: CAT_SECRETS, message: 'No secret-looking variable carries a PUBLIC_ prefix' });
  }

  const raw: string[] = [];
  let wrapped = 0;
  for (const dir of [config.appDir || 'app', 'lib', 'src', 'server']) {
    for (const file of sourceFiles(join(root, dir))) {
      const text = readFileSync(file, 'utf8');
      if (/\bsecretFromEnv\s*\(/.test(text)) wrapped++;
      for (const m of text.matchAll(/process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\])/g)) {
        const name = m[1] ?? m[2];
        if (SECRET_NAME.test(name) && !raw.includes(name)) raw.push(name);
      }
    }
  }
  if (raw.length) {
    diags.push({
      level: 'warning',
      category: CAT_SECRETS,
      message: `Secrets read from raw process.env: ${raw.slice(0, 8).join(', ')}${raw.length > 8 ? ', …' : ''}`,
      fix: "Use secretFromEnv('NAME') from @pledgestack/secret — a Secret cannot be logged, serialised or sent to the client",
    });
  } else if (wrapped) {
    diags.push({ level: 'ok', category: CAT_SECRETS, message: `Secrets are read through secretFromEnv() (${wrapped} file(s))` });
  }
}

/** CSP and every `unsafe` / legacy opt-out (ROADMAP goal 51). */
export function checkCspAndOptOuts(config: Partial<PledgeConfig>, diags: Diagnostic[]): void {
  const optOuts = listSecurityOptOuts(config);
  for (const o of optOuts) {
    diags.push({ level: 'warning', category: CAT_CSP, message: `Security opt-out: ${o}` });
  }
  if (config.csp) {
    const values = Object.entries(config.csp).map(([k, v]) => `${k} ${v}`).join('; ');
    const weak = /'unsafe-inline'|'unsafe-eval'|(^|\s)\*(\s|;|$)|\bhttps?:(\s|;|$)/.test(values);
    diags.push(
      weak
        ? { level: 'warning', category: CAT_CSP, message: "Custom CSP allows 'unsafe-inline', 'unsafe-eval' or wildcard sources", fix: 'Remove config.csp to use the nonce/hash-based default policy' }
        : { level: 'ok', category: CAT_CSP, message: 'Custom CSP has no unsafe sources' },
    );
  } else if (optOuts.length === 0) {
    diags.push({ level: 'ok', category: CAT_CSP, message: "Default CSP (nonce/hash scripts, Trusted Types, default-src 'self'); no security opt-outs" });
  }
}

/** Session mode: revocable server-side store vs stateless cookies (ROADMAP goal 74). */
export function checkSessionMode(
  config: Pick<PledgeConfig, 'session'>,
  diags: Diagnostic[],
  opts: { production?: boolean; env?: Record<string, string | undefined> } = {},
): void {
  const s = config.session;
  const production = opts.production === true || (opts.env ?? process.env).NODE_ENV === 'production';
  if (!s) {
    diags.push({ level: 'info', category: CAT_SESSION, message: 'No framework sessions configured' });
    return;
  }
  if (s.store === 'memory' && !production) {
    // Like the rate-limit store: one process is what development runs.
    diags.push({ level: 'info', category: CAT_SESSION, message: "Sessions use the 'memory' store (fine in development; use 'redis' or a SecurityKeyValueStore in production)" });
    return;
  }
  if (s.store === undefined || s.store === 'memory') {
    diags.push({
      level: 'warning',
      category: CAT_SESSION,
      message: s.store === 'memory'
        ? "Sessions use the 'memory' store — revocation works only within one process and is lost on restart"
        : 'Sessions are stateless signed cookies — they cannot be revoked before they expire',
      fix: "Set session.store to 'redis' or a SecurityKeyValueStore for revocable sessions",
    });
  } else {
    diags.push({ level: 'ok', category: CAT_SESSION, message: 'Sessions are revocable (server-side store)' });
  }
}

/** True when `version` is below `floor` (major.minor.patch). */
export function versionBelow(version: string, floor: string): boolean {
  const a = version.replace(/^v/, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const b = floor.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return false;
}

/** Installed pledgepack version (from the app's node_modules), or null. */
export function installedPledgepackVersion(rootDir: string): string | null {
  const p = join(rootDir, 'node_modules', 'pledgepack', 'package.json');
  if (!existsSync(p)) return null;
  try {
    const v = (JSON.parse(readFileSync(p, 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** pledgepack version vs `MIN_PLEDGEPACK_VERSION` (CONTRACT manifest v2, ROADMAP goal 26). */
export function checkPledgepackVersion(
  config: Pick<PledgeConfig, 'bundler' | 'rootDir'>,
  diags: Diagnostic[],
  version: string | null = installedPledgepackVersion(config.rootDir),
  min = MIN_PLEDGEPACK_VERSION,
): void {
  if ((config.bundler ?? 'pledgepack') !== 'pledgepack') {
    diags.push({ level: 'info', category: CAT_PP, message: `Bundler is ${config.bundler} — pledgepack checks (capabilities, CSP hashes) do not run at build time` });
    return;
  }
  if (!version) {
    diags.push({ level: 'warning', category: CAT_PP, message: 'pledgepack is not installed in this project', fix: `npm install -D pledgepack@>=${min}` });
  } else if (versionBelow(version, min)) {
    diags.push({
      level: 'error',
      category: CAT_PP,
      message: `pledgepack@${version} is below the minimum trusted version ${min} (no manifest v2: capabilities, CSP hashes, Trusted Types)`,
      fix: `npm install -D pledgepack@>=${min}`,
    });
  } else {
    diags.push({ level: 'ok', category: CAT_PP, message: `pledgepack@${version} (minimum ${min})` });
  }
}

/** Shared rate-limit store when running in production (ROADMAP goal 77). */
export function checkRateLimitStore(
  config: Pick<PledgeConfig, 'rateLimit' | 'security'>,
  diags: Diagnostic[],
  opts: { production?: boolean; env?: Record<string, string | undefined> } = {},
): void {
  const env = opts.env ?? process.env;
  const production = opts.production === true || env.NODE_ENV === 'production';
  const policy = rateLimitStorePolicy(config, env);
  if (policy.level === 'ok') {
    diags.push({ level: 'ok', category: CAT_RL, message: config.rateLimit === false ? 'Rate limiting is disabled (reported as an opt-out)' : 'Rate limiting uses a shared store' });
    return;
  }
  if (!production) {
    diags.push({ level: 'info', category: CAT_RL, message: 'Rate limiting uses the per-process memory store (fine in development)' });
    return;
  }
  diags.push({
    level: policy.level === 'error' ? 'error' : 'warning',
    category: CAT_RL,
    message: policy.message ?? 'rate limiting uses the per-process memory store',
    fix: 'Set rateLimit.store for multi-instance production: sqlRateLimitStore on the app\'s own Postgres or SQLite, or redisRateLimitStore',
  });
}

/** All vision checks, in report order. */
export function checkVisionPosture(config: PledgeConfig, diags: Diagnostic[], opts: { production?: boolean } = {}): void {
  checkCapabilities(config, diags);
  checkSecrets(config, diags);
  checkCspAndOptOuts(config, diags);
  checkSessionMode(config, diags, opts);
  checkPledgepackVersion(config, diags);
  checkRateLimitStore(config, diags, opts);
}
