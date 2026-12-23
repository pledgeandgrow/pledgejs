/**
 * Runtime enforcement of the capabilities PledgePack recorded in the route
 * manifest (CONTRACT §3, "Host and path qualifiers are recorded in the
 * manifest for pledgejs to enforce at run time").
 *
 * - ROADMAP goal 46: outbound network allowlist. `net:<host>` grants become
 *   the only hosts server code may reach through `fetch`, `http(s).request`
 *   and `http(s).get`. A bare `net` grant anywhere disables the allowlist
 *   unless `egress.enforce` is set.
 * - ROADMAP goal 47: Node permission model flags for `pledge start`, with
 *   filesystem access limited to the app and the declared `fs:*:<path>`.
 * - ROADMAP goal 51: no silent opt-outs — each `unsafe` key is reported.
 */
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import http from 'node:http';
import https from 'node:https';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setEgressScopeHook } from './egress-hook';

/** Thrown when server code reaches a host the app did not declare. */
export class EgressDeniedError extends Error {
  constructor(readonly host: string, readonly route?: string) {
    super(
      route
        ? `Outbound request to "${host}" blocked: route ${route} has no \`net:${host}\` capability. ` +
            'Each route may reach only the hosts its own modules were built with (ROADMAP-2 goal 146).'
        : `Outbound request to "${host}" blocked: the host is not in the egress allowlist. ` +
            `Declare it with a \`net:${host}\` capability or \`egress.allow\` in pledge.config.ts.`,
    );
    this.name = 'EgressDeniedError';
  }
}

/** Extracts the allowed hosts from capability strings (`net:<host>`). */
export function egressHostsFromCapabilities(capabilities: readonly string[]): { hosts: string[]; unrestricted: boolean } {
  const hosts = new Set<string>();
  let unrestricted = false;
  for (const c of capabilities) {
    if (c === 'net') unrestricted = true;
    else if (c.startsWith('net:')) hosts.add(c.slice(4).toLowerCase());
  }
  return { hosts: [...hosts].sort(), unrestricted };
}

/** Whether `host` (optionally `host:port`) matches an allowlist entry (`*.x.com` wildcards). */
export function hostAllowed(host: string, port: string | number | undefined, allow: readonly string[]): boolean {
  if (allow.includes('*')) return true;
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const withPort = port !== undefined && port !== '' ? `${h}:${port}` : h;
  for (const raw of allow) {
    const entry = raw.toLowerCase();
    if (entry === h || entry === withPort) return true;
    if (entry.startsWith('*.')) {
      const suffix = entry.slice(1); // ".x.com"
      if (h.endsWith(suffix) && h.length > suffix.length) return true;
    }
  }
  return false;
}

export interface EgressOptions {
  allow: readonly string[];
  /** Called once per denied host (for logging). */
  onDeny?: (host: string) => void;
  /**
   * Learning mode (`pledge dev`): a host outside the allowlist is reported
   * here and the connection goes ahead. `route` is the route that reached it,
   * when the request ran in a route scope.
   */
  learn?: (host: string, port: string | undefined, route: string | undefined) => void;
}

interface Installed {
  restore(): void;
}

let installed: Installed | null = null;

function hostOf(input: unknown): { host: string; port?: string } | null {
  try {
    if (typeof input === 'string' || input instanceof URL) {
      const u = new URL(String(input));
      return { host: u.hostname, port: u.port };
    }
    if (input && typeof input === 'object') {
      const o = input as { url?: string; hostname?: string; host?: string; port?: string | number };
      if (typeof o.url === 'string') {
        const u = new URL(o.url);
        return { host: u.hostname, port: u.port };
      }
      const host = o.hostname ?? (typeof o.host === 'string' ? o.host.replace(/:\d+$/, '') : undefined);
      if (host) return { host, port: o.port === undefined ? undefined : String(o.port) };
      return { host: 'localhost', port: o.port === undefined ? undefined : String(o.port) };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Installs the allowlist on `globalThis.fetch`, `http.request/get` and
 * `https.request/get` (ESM named imports are re-synced). Idempotent: a second
 * call replaces the allowlist. Returns an uninstaller (tests).
 */
export function installEgressAllowlist(opts: EgressOptions): () => void {
  installed?.restore();
  const allow = [...opts.allow];
  const denied = new Set<string>();
  const check = (target: unknown): void => {
    const t = hostOf(target);
    if (!t) throw new EgressDeniedError('<unparseable>');
    if (opts.learn) {
      const scope = egressScopeStore.getStore();
      if (!hostAllowed(t.host, t.port, allow) || (scope?.allow && !hostAllowed(t.host, t.port, scope.allow))) opts.learn(t.host, t.port, scope?.route);
      return;
    }
    if (!hostAllowed(t.host, t.port, allow)) {
      if (!denied.has(t.host)) {
        denied.add(t.host);
        opts.onDeny?.(t.host);
      }
      throw new EgressDeniedError(t.host);
    }
    // ROADMAP-2 goal 146: inside a request, the matched route's own grants.
    const scope = egressScopeStore.getStore();
    if (scope?.allow && !hostAllowed(t.host, t.port, scope.allow)) {
      opts.onDeny?.(`${t.host} (route ${scope.route})`);
      throw new EgressDeniedError(t.host, scope.route);
    }
  };

  const origFetch = globalThis.fetch;
  const guardedFetch: typeof fetch = (input, init) => {
    try {
      check(input instanceof Request ? input.url : input);
    } catch (err) {
      return Promise.reject(err);
    }
    return origFetch(input, init);
  };
  globalThis.fetch = guardedFetch;

  type Req = typeof http.request;
  const wrap = (mod: typeof http | typeof https, defaultHost: string) => {
    const origRequest = mod.request as Req;
    const origGet = mod.get as Req;
    const guard = (orig: Req): Req =>
      ((...args: unknown[]) => {
        const first = args[0];
        check(typeof first === 'string' || first instanceof URL ? first : { hostname: defaultHost, ...(first as object) });
        return (orig as (...a: unknown[]) => ReturnType<Req>)(...args);
      }) as Req;
    (mod as { request: Req }).request = guard(origRequest);
    (mod as { get: Req }).get = guard(origGet);
    return () => {
      (mod as { request: Req }).request = origRequest;
      (mod as { get: Req }).get = origGet;
    };
  };
  const restoreHttp = wrap(http, 'localhost');
  const restoreHttps = wrap(https, 'localhost');
  syncBuiltinESMExports();

  installed = {
    restore() {
      globalThis.fetch = origFetch;
      restoreHttp();
      restoreHttps();
      syncBuiltinESMExports();
    },
  };
  return () => {
    installed?.restore();
    installed = null;
  };
}

interface EgressScope {
  route?: string;
  /** null/undefined: no narrowing (outside a route, or the route has bare `net`). */
  allow?: string[] | null;
}

const egressScopeStore = new AsyncLocalStorage<EgressScope>();

export interface RouteEgressInput {
  /** Manifest `routes[]`: project-relative module file and its capabilities. */
  routes: ReadonlyArray<{ path?: string; file: string; capabilities: readonly string[] }>;
  rootDir: string;
  /** Always reachable from every route (`egress.allow`, the server's own address). */
  base?: readonly string[];
}

/** Per-route allowlists: file → hosts (null = bare `net`, unrestricted). */
export function routeEgressScopes(input: RouteEgressInput): Map<string, { route: string; allow: string[] | null }> {
  const out = new Map<string, { route: string; allow: string[] | null }>();
  for (const r of input.routes) {
    const { hosts, unrestricted } = egressHostsFromCapabilities(r.capabilities);
    out.set(r.file.replace(/\\/g, '/'), {
      route: r.path ?? r.file,
      allow: unrestricted ? null : [...new Set([...hosts, ...(input.base ?? []).map((h) => h.toLowerCase())])].sort(),
    });
  }
  return out;
}

/**
 * Installs the hook the request handler uses to run each request in an
 * egress scope narrowed to the matched route (ROADMAP-2 goal 146). Only takes
 * effect where the egress allowlist is installed. Returns an uninstaller.
 */
export function installRouteEgressScopes(input: RouteEgressInput): () => void {
  const scopes = routeEgressScopes(input);
  const root = input.rootDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const fold = /^[A-Za-z]:/.test(root);
  setEgressScopeHook({
    run: (fn) => egressScopeStore.run({}, fn),
    enter(filePath) {
      const store = egressScopeStore.getStore();
      if (!store) return;
      const f = filePath.replace(/\\/g, '/');
      const inRoot = fold ? f.toLowerCase().startsWith(root.toLowerCase() + '/') : f.startsWith(root + '/');
      const rel = inRoot ? f.slice(root.length + 1) : f;
      const s = scopes.get(rel);
      // A route the manifest does not know gets only the base hosts.
      store.route = s?.route ?? rel;
      store.allow = s ? s.allow : [...(input.base ?? [])];
    },
  });
  return () => setEgressScopeHook(null);
}

export interface EgressDecisionInput {
  capabilities: readonly string[];
  egress?: { allow?: string[]; enforce?: boolean };
  unsafe?: { egress?: false };
  /** Hosts the server itself listens on (always allowed). */
  selfHosts?: string[];
}

/**
 * Decides whether and how to enforce egress. Enforced when `egress.enforce`
 * is set, or when every network grant is host-qualified. `unsafe.egress:
 * false` turns it off (and is reported by `listSecurityOptOuts`).
 */
export function egressDecision(input: EgressDecisionInput): { enforce: boolean; allow: string[] } {
  if (input.unsafe?.egress === false) return { enforce: false, allow: [] };
  const { hosts, unrestricted } = egressHostsFromCapabilities(input.capabilities);
  const allow = [...new Set([...hosts, ...(input.egress?.allow ?? []).map((h) => h.toLowerCase()), ...(input.selfHosts ?? [])])].sort();
  const enforce = input.egress?.enforce === true || (!unrestricted && input.capabilities.length > 0);
  return { enforce, allow };
}

/** Node major/minor of the running process. */
function nodeVersion(v = process.versions.node): [number, number] {
  const [maj, min] = v.split('.').map((n) => parseInt(n, 10));
  return [maj, min];
}

/**
 * The permission-model flag: `--permission` from Node 22.13 / 23.5, the
 * experimental flag on 20.x–22.12. Returns null when unsupported (< 20).
 */
export function permissionFlag(version = process.versions.node): string | null {
  const [maj, min] = nodeVersion(version);
  if (maj < 20) return null;
  if (maj > 23 || (maj === 23 && min >= 5) || (maj === 22 && min >= 13)) return '--permission';
  return '--experimental-permission';
}

export interface PermissionInput {
  rootDir: string;
  /** Capabilities from the manifest (routes + report). */
  capabilities: readonly string[];
  /** Extra readable paths (e.g. the installed framework if it lives outside rootDir). */
  extraRead?: string[];
  nodeVersionString?: string;
}

/**
 * ROADMAP goal 47: the flags `pledge start` re-executes Node with.
 * Reads: the app root (code, node_modules, build output) and the OS temp
 * dir. Writes: only `fs:write:<path>` grants (a bare `fs`/`fs:write` grant
 * opens the app root); what the app may write it may read too, as in the OS
 * sandbox. Child processes and workers only with a `process`
 * grant. Native addons stay disabled.
 */
export function nodePermissionArgs(input: PermissionInput): string[] | null {
  const flag = permissionFlag(input.nodeVersionString);
  if (!flag) return null;
  const root = resolve(input.rootDir);
  const abs = (p: string) => (isAbsolute(p) ? resolve(p) : resolve(root, p));
  const read = new Set<string>([root, resolve(tmpdir()), ...(input.extraRead ?? []).map(abs)]);
  const write = new Set<string>();
  // Node takes a path that does not exist yet for a single file: a server
  // started before `data/` was made could make the folder and nothing in it.
  const tree = (p: string) => [p, `${p.replace(/[\\/]+$/, '')}${sep}*`];
  let processGrant = false;
  for (const c of input.capabilities) {
    if (c === 'fs' || c === 'fs:write') write.add(root);
    else if (c.startsWith('fs:write:')) {
      for (const p of tree(abs(c.slice('fs:write:'.length)))) {
        write.add(p);
        if (p !== root && !p.startsWith(`${root}${sep}`)) read.add(p);
      }
    } else if (c.startsWith('fs:read:')) read.add(abs(c.slice('fs:read:'.length)));
    else if (c === 'process') processGrant = true;
  }
  const args = [flag];
  for (const p of [...read].sort()) args.push(`--allow-fs-read=${p}`);
  for (const p of [...write].sort()) args.push(`--allow-fs-write=${p}`);
  if (processGrant) args.push('--allow-child-process', '--allow-worker');
  return args;
}

/**
 * Read paths the app's installed dependencies live at when they are not
 * inside the app directory: every `node_modules` above the app (hoisted
 * installs, the pnpm `.pnpm` store at a workspace root) and the real
 * directory of each symlinked package (pnpm/yarn workspace links),
 * followed through those packages' own `node_modules`. Without these,
 * `pledge start` under the permission model cannot load React in a
 * monorepo app. Read-only: nothing here is ever writable.
 */
export function dependencyReadPaths(rootDir: string): string[] {
  // Real paths throughout: modules load from their real location, and the
  // coverage check below compares against real package paths. With a
  // symlinked app path (macOS `/var` -> `/private/var`) mixing the two made
  // every store package look uncovered and get its own grant.
  const realOrSelf = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const root = realOrSelf(resolve(rootDir));
  const out = new Set<string>();
  const covered = (p: string) => [root, ...out].some((d) => {
    const rel = relative(d, p);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  });
  for (let dir = resolve(root, '..'); ; dir = resolve(dir, '..')) {
    const nm = join(dir, 'node_modules');
    if (existsSync(nm)) out.add(realOrSelf(nm));
    if (resolve(dir, '..') === dir) break;
  }
  const queue = [root];
  const seen = new Set<string>();
  while (queue.length > 0 && seen.size < 2000) {
    const pkg = queue.shift()!;
    if (seen.has(pkg)) continue;
    seen.add(pkg);
    for (const entry of packageEntries(join(pkg, 'node_modules'))) {
      let real: string;
      try {
        real = realpathSync(entry);
      } catch {
        continue;
      }
      if (covered(real)) continue;
      // In pnpm's store a package finds its own dependencies next to it, not
      // inside it. An app linked to a package of another workspace gets that
      // store as one path: one per package makes the command line too long
      // for Windows.
      const store = /^.*?[\\/]node_modules[\\/]\.pnpm(?=[\\/])/.exec(real)?.[0];
      out.add(store ?? real);
      if (!store) queue.push(real);
    }
  }
  return [...out].sort();
}

function packageEntries(nodeModules: string): string[] {
  let names: string[];
  try {
    names = readdirSync(nodeModules);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of names) {
    if (name.startsWith('.')) continue;
    if (name.startsWith('@')) {
      try {
        for (const sub of readdirSync(join(nodeModules, name))) out.push(join(nodeModules, name, sub));
      } catch {
        /* not a scope directory */
      }
    } else out.push(join(nodeModules, name));
  }
  return out;
}

/** Whether this process already runs under the Node permission model. */
export function underNodePermission(): boolean {
  const p = (process as unknown as { permission?: { has?: (scope: string) => boolean } }).permission;
  return typeof p?.has === 'function';
}

/** Runtime CSP inputs read from the manifest (ROADMAP goals 38, 56). */
export interface RuntimeCsp {
  /** `'sha…'` sources for pledgepack-emitted inline scripts (normally empty). */
  scriptHashes?: string[];
  /** `'sha…'` sources for pledgepack-emitted inline styles. */
  styleHashes?: string[];
  /** Trusted Types policy names; `false` disables enforcement (unsafe.trustedTypes). */
  trustedTypesPolicies?: string[] | false;
}
