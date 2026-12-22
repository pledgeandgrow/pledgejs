/**
 * PledgeStack ↔ PledgePack contract v2, §2–§3: the build policy.
 *
 * pledgejs writes `.pledge/build-policy.json` before every `build` and `dev`
 * and passes `--framework pledgestack --policy <path>` to the binary. The
 * policy tells pledgepack which modules are client entries, which imports
 * mark server-only or secret code, which capabilities each module or package
 * is granted, the per-route JS budgets and the CSP/SRI settings. pledgepack
 * enforces it on the module graph and reports violations as diagnostics
 * (see ./diagnostics.ts).
 *
 * ROADMAP goals 42–45 (secret, boundary and capability checks), 79 (JS
 * budgets) and 38 (Trusted Types policy names).
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import { toPledgepackPath, type PolicyEntry } from './entries';

export const BUILD_POLICY_SCHEMA_VERSION = 1;
/** Policy path relative to the project root (CONTRACT §3). */
export const BUILD_POLICY_REL_PATH = '.pledge/build-policy.json';

export type PolicyMode = 'strict' | 'standard';
export type InlineScripts = 'forbid' | 'hash' | 'allow';

export interface BuildPolicy {
  schema_version: 1;
  mode: PolicyMode;
  framework: 'pledgestack';
  client_entries: string[];
  server_only: { markers: string[]; patterns: string[] };
  secrets: { markers: string[]; public_env_prefix: string };
  capabilities: {
    modules: Record<string, string[]>;
    packages: Record<string, string[]>;
    default_app: string[];
    default_package: string[];
  };
  js_budgets: { default?: number; routes: Record<string, number> };
  csp: { inline_scripts: InlineScripts; trusted_types_policies: string[] };
  sri: 'sha256' | 'sha384' | 'sha512';
  reproducible: boolean;
}

/** CONTRACT-V3 §2. */
export const BUILD_POLICY_V2_SCHEMA_VERSION = 2;

export interface BuildPolicyV2 extends Omit<BuildPolicy, 'schema_version' | 'client_entries' | 'js_budgets' | 'csp' | 'secrets'> {
  schema_version: 2;
  entries: PolicyEntry[];
  server?: {
    entries: Array<{ id: string; file: string }>;
    target: string;
    externals: { auto: boolean; always: string[] };
  };
  js_budgets: { measure: 'raw' | 'gzip' | 'brotli'; default?: number; routes: Record<string, number> };
  csp: { inline_scripts: InlineScripts; trusted_types_policies: string[]; strict_dynamic: boolean };
  secrets: { markers: string[]; public_env_prefix: string; scan_output: boolean };
  integrity: { node_modules: 'off' | 'warn' | 'error' };
  dev: { live_diagnostics: boolean; allowed_hosts: string[]; fast_refresh: boolean };
}

const TOP_LEVEL_KEYS_V2 = new Set([
  'schema_version', 'mode', 'framework', 'entries', 'server', 'server_only', 'secrets',
  'capabilities', 'js_budgets', 'csp', 'sri', 'reproducible', 'integrity', 'dev',
]);

const TOP_LEVEL_KEYS = new Set([
  'schema_version', 'mode', 'framework', 'client_entries', 'server_only', 'secrets',
  'capabilities', 'js_budgets', 'csp', 'sri', 'reproducible',
]);
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Import specifiers that make a module server-only. The contract's example
 * names `@pledgestack/*`; the framework's published package names are
 * `pledgestack-*` / `pledgestack/server-only`, so both spellings are listed.
 */
export const SERVER_ONLY_MARKERS = [
  'server-only',
  'pledgestack/server-only',
  'pledgestack/server',
  'pledgestack-server',
  'pledgestack-auth',
  '@pledgestack/server',
  '@pledgestack/auth',
  '@pledgestack/secret',
  'pledgestack/secret',
] as const;

/** Import specifiers whose presence in a client graph is a secret leak (PP-SEC-001). */
export const SECRET_MARKERS = ['pledgestack/secret', '@pledgestack/secret'] as const;

/** Client-visible env prefix. Everything else referenced from client code is PP-SEC-002. */
export const PUBLIC_ENV_PREFIX = 'PUBLIC_';

/** Trusted Types policy names the framework creates (CONTRACT §6). */
export const TRUSTED_TYPES_POLICIES = ['pledge', 'pledge#hmr'] as const;

/** Default per-route JS budget in bytes (ROADMAP goal 79), policy v1 (raw bytes). */
export const DEFAULT_JS_BUDGET = 150_000;

/**
 * Default per-route budget for policy v2, in **brotli** bytes of every file
 * the route loads (ROADMAP-2 goals 105–106). See docs/guides/js-budgets.md.
 */
export const DEFAULT_JS_BUDGET_BROTLI = 100_000;

/** Every capability name in the contract vocabulary (§3). */
export const CAPABILITY_NAMES = ['fs', 'net', 'process', 'env', 'eval', 'db'] as const;
export type CapabilityName = (typeof CAPABILITY_NAMES)[number];

/**
 * Framework packages and React get the capabilities they genuinely use so
 * that a default app builds. Third-party packages get nothing unless the app
 * grants it in `config.capabilities.packages` (supply-chain defence).
 */
export const FRAMEWORK_PACKAGE_GRANTS: Record<string, string[]> = {
  // `pledgestack/server` loads renderer adapters and optional drivers with
  // computed import() specifiers (eval in pledgepack's model).
  pledgestack: ['fs', 'net', 'env', 'process', 'db', 'eval'],
  'pledgestack-server': ['fs', 'net', 'env', 'process', 'db'],
  'pledgestack-core': ['fs', 'net', 'env', 'process', 'db'],
  'pledgestack-shared': ['fs', 'env'],
  'pledgestack-client': ['net'],
  'pledgestack-auth': ['net', 'env'],
  'pledgestack-api': ['net', 'env', 'db'],
  '@pledgestack/secret': ['env'],
  '@pledgestack/db': ['db', 'net', 'fs'],
  // App toolkit: data layer (db), local-disk uploads/migrations/file mail (fs), dev-inbox gate (env),
  // outbound webhooks through the SSRF-safe fetch (net; ROADMAP-2 goal 173).
  '@pledgestack/kit': ['db', 'env', 'fs', 'net'],
  // Reached through `pledgestack/server`: on-demand TS transforms (esbuild) and
  // React's RSC client, whose development build evaluates server-sent code frames.
  esbuild: ['env', 'fs', 'process'],
  'react-server-dom-webpack': ['eval'],
  react: ['env'],
  'react-dom': ['env'],
  scheduler: ['env'],
};

/**
 * Whether `cap` is a well-formed capability string: `fs`, `fs:read`,
 * `fs:read:<path>`, `fs:write[:<path>]`, `net`, `net:<host>`, `process`,
 * `env`, `eval`, `db`.
 */
export function isValidCapability(cap: unknown): cap is string {
  if (typeof cap !== 'string' || cap.length === 0 || cap.length > 512) return false;
  // eslint-disable-next-line no-control-regex -- reject control characters outright
  if (/[\x00-\x1f\x7f\s]/.test(cap)) return false;
  const [name, ...rest] = cap.split(':');
  switch (name) {
    case 'process':
    case 'env':
    case 'eval':
    case 'db':
      return rest.length === 0;
    case 'net':
      return rest.length === 0 || (rest.length === 1 && /^(\*\.)?[A-Za-z0-9.-]+(:\d{1,5})?$/.test(rest[0]))
        || (rest.length === 2 && /^[A-Za-z0-9.-]+$/.test(rest[0]) && /^\d{1,5}$/.test(rest[1]));
    case 'fs':
      if (rest.length === 0) return true;
      if (rest[0] !== 'read' && rest[0] !== 'write') return false;
      return rest.length === 1 || (rest.length >= 2 && rest.slice(1).join(':').length > 0);
    default:
      return false;
  }
}

/** The capability name (`net` for `net:api.stripe.com`). */
export function capabilityName(cap: string): string {
  return cap.split(':')[0];
}

/** Strips a trailing `as const` / whitespace and parses a literal array of strings. */
function parseStringArrayLiteral(src: string): string[] | null {
  const body = src.trim();
  if (!body.startsWith('[') || !body.endsWith(']')) return null;
  const inner = body.slice(1, -1).trim();
  if (inner === '') return [];
  const items: string[] = [];
  const re = /\s*(['"])((?:(?!\1)[^\\\n]|\\.)*)\1\s*(?:,|$)/y;
  let pos = 0;
  while (pos < inner.length) {
    re.lastIndex = pos;
    const m = re.exec(inner);
    if (!m) return null;
    items.push(m[2]);
    pos = re.lastIndex;
    if (/^\s*$/.test(inner.slice(pos))) break;
  }
  return items;
}

/**
 * ROADMAP goal 44: a route or module declares its capabilities with a static
 * export, `export const capabilities = ['db', 'net:api.stripe.com'] as const`.
 * The value must be a literal array of strings so the build can read it
 * without executing the module. Returns null when the file declares none.
 * Throws on a declaration that is present but not statically readable, or
 * that names an unknown capability.
 */
export function readDeclaredCapabilities(source: string, file = '<module>'): string[] | null {
  const m = /export\s+const\s+capabilities\s*(?::[^=]+)?=\s*(\[[^\]]*\])(\s*as\s+const)?/.exec(source);
  if (!m) {
    if (/export\s+const\s+capabilities\b/.test(source)) {
      throw new Error(`${file}: \`export const capabilities\` must be a literal array of strings`);
    }
    return null;
  }
  const list = parseStringArrayLiteral(m[1]);
  if (list === null) {
    throw new Error(`${file}: \`export const capabilities\` must be a literal array of strings`);
  }
  for (const cap of list) {
    if (!isValidCapability(cap)) {
      throw new Error(`${file}: unknown capability ${JSON.stringify(cap)} (expected fs, fs:read[:path], fs:write[:path], net, net:<host>, process, env, eval or db)`);
    }
  }
  return [...new Set(list)].sort();
}

/** Route convention basenames whose `capabilities` export is honoured. */
const DECLARING_FILE = /^(page|layout|route|middleware|loading|error|not-found|template|default)\.(tsx?|jsx?|mjs)$/;

/** Walks the app dir and collects `export const capabilities` declarations. */
export function collectRouteCapabilities(rootDir: string, appDir: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const base = join(rootDir, appDir);
  if (!existsSync(base)) return out;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (DECLARING_FILE.test(entry.name)) {
        const caps = readDeclaredCapabilities(readFileSync(full, 'utf-8'), full);
        if (caps) out[relative(rootDir, full).split(sep).join('/')] = caps;
      }
    }
  };
  walk(base);
  return out;
}

/** Configuration subset the policy is derived from. */
export type PolicyConfig = Pick<PledgeConfig, 'rootDir' | 'appDir' | 'security'> & {
  capabilities?: PledgeConfig['capabilities'];
  jsBudgets?: PledgeConfig['jsBudgets'];
  unsafe?: PledgeConfig['unsafe'];
};

/**
 * Builds the policy for `config` (CONTRACT §3).
 *
 * Decisions (recorded in ROADMAP.md, goal 44/45):
 * - `security: 'strict'` → policy mode `strict`, and app code gets no
 *   capabilities by default: every route declares what it uses.
 * - `standard` → app code defaults to `db`, `env` and `net`; `fs`, `process`
 *   and `eval` must still be granted explicitly.
 * - npm packages get nothing by default in both modes, except the framework
 *   packages and React (FRAMEWORK_PACKAGE_GRANTS).
 */
export function createBuildPolicy(
  config: PolicyConfig,
  opts: { dev?: boolean; routeCapabilities?: Record<string, string[]> } = {},
): BuildPolicy {
  const strict = config.security === 'strict';
  const caps = config.capabilities ?? {};
  const modules: Record<string, string[]> = {};
  const add = (glob: string, list: readonly string[]) => {
    for (const c of list) {
      if (!isValidCapability(c)) throw new Error(`capabilities: unknown capability ${JSON.stringify(c)} for ${glob}`);
    }
    modules[glob] = [...new Set([...(modules[glob] ?? []), ...list])].sort();
  };
  for (const [glob, list] of Object.entries(caps.modules ?? {})) add(glob, list);
  const routeCaps = opts.routeCapabilities ?? collectRouteCapabilities(config.rootDir, config.appDir);
  for (const [file, list] of Object.entries(routeCaps)) add(file, list);

  const packages: Record<string, string[]> = { ...FRAMEWORK_PACKAGE_GRANTS };
  for (const [name, list] of Object.entries(caps.packages ?? {})) {
    for (const c of list) {
      if (!isValidCapability(c)) throw new Error(`capabilities.packages: unknown capability ${JSON.stringify(c)} for ${name}`);
    }
    packages[name] = [...new Set(list)].sort();
  }

  const appDir = config.appDir.replace(/\\/g, '/').replace(/\/+$/, '') || 'app';
  const budgets = config.jsBudgets ?? {};
  const inline: InlineScripts = config.unsafe?.inlineScripts === 'allow' ? 'allow' : 'forbid';

  return {
    schema_version: BUILD_POLICY_SCHEMA_VERSION,
    mode: strict ? 'strict' : 'standard',
    framework: 'pledgestack',
    client_entries: [`${appDir}/**/*.client.tsx`, `${appDir}/**/*.client.ts`, '.pledge/client-entry.tsx'],
    server_only: {
      markers: [...SERVER_ONLY_MARKERS],
      patterns: ['**/*.server.ts', '**/*.server.tsx', `${appDir}/**/actions.ts`],
    },
    secrets: { markers: [...SECRET_MARKERS], public_env_prefix: PUBLIC_ENV_PREFIX },
    capabilities: {
      modules: sortKeys(modules),
      packages: sortKeys(packages),
      default_app: caps.defaultApp ? [...caps.defaultApp].sort() : strict ? [] : ['db', 'env', 'net'],
      default_package: caps.defaultPackage ? [...caps.defaultPackage].sort() : [],
    },
    js_budgets: { default: budgets.default ?? DEFAULT_JS_BUDGET, routes: sortKeys(budgets.routes ?? {}) },
    csp: {
      inline_scripts: inline,
      trusted_types_policies: opts.dev ? [...TRUSTED_TYPES_POLICIES] : ['pledge'],
    },
    sri: 'sha384',
    reproducible: true,
  };
}

function sortKeys<T>(obj: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of Object.keys(obj).sort()) out[k] = obj[k];
  return out;
}

/**
 * Validates a parsed policy with the same rules pledgepack applies (§3):
 * known schema_version, no unknown top-level keys, no prototype keys at any
 * depth, and well-formed capabilities. Returns the list of problems.
 */
export function validateBuildPolicy(raw: unknown): string[] {
  const errors: string[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return ['build policy must be a JSON object'];
  const walk = (v: unknown, path: string) => {
    if (typeof v !== 'object' || v === null) return;
    for (const k of Object.keys(v)) {
      if (PROTOTYPE_KEYS.has(k)) errors.push(`forbidden prototype key at ${path}.${k}`);
      walk((v as Record<string, unknown>)[k], `${path}.${k}`);
    }
  };
  // JSON.parse keeps `__proto__` as an own key, so Object.keys sees it.
  walk(raw, '$');
  const p = raw as Record<string, unknown>;
  const v2 = p.schema_version === BUILD_POLICY_V2_SCHEMA_VERSION;
  if (p.schema_version !== BUILD_POLICY_SCHEMA_VERSION && !v2) {
    errors.push(`unsupported build policy schema_version ${JSON.stringify(p.schema_version)}`);
  }
  const keys = v2 ? TOP_LEVEL_KEYS_V2 : TOP_LEVEL_KEYS;
  for (const k of Object.keys(p)) if (!keys.has(k)) errors.push(`unknown top-level key ${JSON.stringify(k)}`);
  if (v2) {
    const entries = p.entries;
    if (!Array.isArray(entries)) errors.push('entries must be an array');
    else {
      const ids = new Set<string>();
      for (const e of entries as Array<Record<string, unknown>>) {
        if (!e || typeof e !== 'object') { errors.push('entry must be an object'); continue; }
        if (typeof e.id !== 'string' || !e.id) errors.push('entry without id');
        else if (ids.has(e.id)) errors.push(`duplicate entry id ${JSON.stringify(e.id)}`);
        else ids.add(e.id);
        if (e.kind !== 'runtime' && e.kind !== 'route' && e.kind !== 'island') errors.push(`entry ${JSON.stringify(e.id)}: unknown kind ${JSON.stringify(e.kind)}`);
        if (typeof e.file !== 'string' || !e.file || e.file.includes('..') || /^([a-zA-Z]:|\/|\\)/.test(e.file)) errors.push(`entry ${JSON.stringify(e.id)}: file must be a project-relative path`);
        if (e.kind === 'route' && (!Array.isArray(e.routes) || e.routes.length === 0)) errors.push(`route entry ${JSON.stringify(e.id)} lists no routes`);
        if (Array.isArray(e.routes) && e.routes.some((r) => typeof r !== 'string' || !r.startsWith('/'))) errors.push(`entry ${JSON.stringify(e.id)}: routes must start with /`);
      }
    }
    const jb = p.js_budgets as Record<string, unknown> | undefined;
    if (jb && jb.measure !== undefined && !['raw', 'gzip', 'brotli'].includes(jb.measure as string)) errors.push('js_budgets.measure must be raw, gzip or brotli');
  }
  if (p.mode !== undefined && p.mode !== 'strict' && p.mode !== 'standard') errors.push('mode must be "strict" or "standard"');
  if (p.framework !== undefined && p.framework !== 'pledgestack') errors.push('framework must be "pledgestack"');
  const caps = p.capabilities as Record<string, unknown> | undefined;
  if (caps && typeof caps === 'object') {
    for (const group of ['modules', 'packages'] as const) {
      const g = caps[group];
      if (g === undefined) continue;
      if (typeof g !== 'object' || g === null) { errors.push(`capabilities.${group} must be an object`); continue; }
      for (const [k, list] of Object.entries(g)) {
        if (!Array.isArray(list) || !list.every(isValidCapability)) errors.push(`capabilities.${group}[${JSON.stringify(k)}] holds an invalid capability`);
      }
    }
    for (const d of ['default_app', 'default_package'] as const) {
      const list = caps[d];
      if (list !== undefined && (!Array.isArray(list) || !list.every(isValidCapability))) errors.push(`capabilities.${d} holds an invalid capability`);
    }
  }
  if (p.sri !== undefined && !['sha256', 'sha384', 'sha512'].includes(p.sri as string)) errors.push('sri must be sha256, sha384 or sha512');
  return errors;
}

/** Writes the policy to `<root>/.pledge/build-policy.json` and returns its absolute path. */
export function writeBuildPolicy(rootDir: string, policy: BuildPolicy): string {
  const problems = validateBuildPolicy(policy);
  if (problems.length) throw new Error(`refusing to write an invalid build policy: ${problems.join('; ')}`);
  const path = join(rootDir, BUILD_POLICY_REL_PATH);
  mkdirSync(join(rootDir, '.pledge'), { recursive: true });
  writeFileSync(path, JSON.stringify(policy, null, 2) + '\n', 'utf-8');
  return path;
}

/** The global flags every pledgepack invocation gets (CONTRACT §2). */
export function contractArgs(policyPath: string): string[] {
  return ['--framework', 'pledgestack', '--policy', policyPath];
}

export interface PolicyV2Options {
  dev?: boolean;
  routeCapabilities?: Record<string, string[]>;
  entries: PolicyEntry[];
  server?: BuildPolicyV2['server'];
  allowedHosts?: string[];
}

/** Builds a CONTRACT-V3 §2 policy: v1 rules plus entries, brotli budgets and the dev block. */
export function createBuildPolicyV2(config: PolicyConfig, opts: PolicyV2Options): BuildPolicyV2 {
  const { schema_version: _v, client_entries: _ce, js_budgets: _jb, csp, secrets, ...v1 } = createBuildPolicy(config, opts);
  const budgets = config.jsBudgets ?? {};
  const routes: Record<string, number> = {};
  for (const [k, v] of Object.entries(budgets.routes ?? {})) routes[toPledgepackPath(k)] = v;
  // pledgepack 0.5.0 (handoff 2) puts React's NODE_ENV-dead development
  // build in the policy graph of client entries, and it uses `new Function`.
  // Only the production build is emitted (checked in contract-e2e), so the
  // grant covers a module that never ships. CONTRACT-NOTES 2026-12-12
  // "pledgejs — §2 react-dom eval"; drop it once the graph skips dead
  // NODE_ENV branches.
  const packages = { ...v1.capabilities.packages };
  if (!config.capabilities?.packages?.['react-dom']) packages['react-dom'] = [...new Set([...(packages['react-dom'] ?? []), 'eval'])].sort();
  return {
    schema_version: BUILD_POLICY_V2_SCHEMA_VERSION,
    ...v1,
    capabilities: { ...v1.capabilities, packages },
    entries: opts.entries,
    ...(opts.server ? { server: opts.server } : {}),
    js_budgets: { measure: 'brotli', default: budgets.default ?? DEFAULT_JS_BUDGET_BROTLI, routes: sortKeys(routes) },
    csp: { ...csp, strict_dynamic: false },
    secrets: { ...secrets, scan_output: true },
    integrity: { node_modules: 'warn' },
    dev: { live_diagnostics: true, allowed_hosts: opts.allowedHosts ?? ['localhost', '127.0.0.1'], fast_refresh: true },
  };
}

/** Writes a v2 policy (validated) to `<root>/.pledge/build-policy.json`. */
export function writeBuildPolicyV2(rootDir: string, policy: BuildPolicyV2): string {
  const problems = validateBuildPolicy(policy);
  if (problems.length) throw new Error(`refusing to write an invalid build policy: ${problems.join('; ')}`);
  const path = join(rootDir, BUILD_POLICY_REL_PATH);
  mkdirSync(join(rootDir, '.pledge'), { recursive: true });
  writeFileSync(path, JSON.stringify(policy, null, 2) + '\n', 'utf-8');
  return path;
}
