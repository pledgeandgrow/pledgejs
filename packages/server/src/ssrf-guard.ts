/**
 * ROADMAP-2 goal 147: SSRF guard on the server's global `fetch`, installed
 * by `pledge start` by default (`unsafe.ssrfGuard: false` opts out and is
 * reported by `listSecurityOptOuts`).
 *
 * Every request goes through pledgestack-auth's `createSafeFetch`: the host
 * is resolved, any private/loopback/link-local/CGNAT/mapped address is
 * refused, the validated address is pinned for the connection (no DNS
 * rebinding between check and connect) and each redirect hop is checked
 * again. Hosts in `allowHosts` (internal services) skip the address check
 * for their own hop only: redirects they send are followed through the
 * guard, so an allowed internal host cannot bounce a request to metadata
 * endpoints.
 */

import { createSafeFetch } from 'pledgestack-auth';
import { egressDecision, hostAllowed, installEgressAllowlist, installRouteEgressScopes, type RouteEgressInput } from './runtime-security';

export class SsrfBlockedError extends Error {
  constructor(readonly url: string, readonly reason: string) {
    super(`SSRF blocked: ${reason} (${url})`);
    this.name = 'SsrfBlockedError';
  }
}

export interface SsrfGuardOptions {
  allowHosts?: readonly string[];
  allowPrivate?: boolean;
  allowLoopback?: boolean;
}

let restoreInstalled: (() => void) | null = null;

function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

/** A guarded fetch built on `base` (the platform fetch). */
export function createGuardedFetch(base: typeof fetch, opts: SsrfGuardOptions = {}): typeof fetch {
  const safe = createSafeFetch({ allowPrivate: opts.allowPrivate, allowLoopback: opts.allowLoopback, allowLinkLocal: false });
  const allowHosts = [...(opts.allowHosts ?? [])];
  const guarded: typeof fetch = async (input, init) => {
    const url = urlOf(input);
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new SsrfBlockedError(url, 'Invalid URL');
    }
    if (allowHosts.length && hostAllowed(parsed.hostname, parsed.port, allowHosts)) {
      // Internal service: its own hop is allowed, its redirects are not trusted.
      const res = await base(input, { ...init, redirect: 'manual' });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location && (init?.redirect ?? 'follow') === 'follow') {
        return guarded(new URL(location, url).href, { ...init, method: res.status === 303 ? 'GET' : init?.method, body: res.status === 303 ? undefined : init?.body });
      }
      return res;
    }
    try {
      return await safe(input, init);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('SSRF blocked: ')) throw new SsrfBlockedError(url, msg.slice('SSRF blocked: '.length));
      throw err;
    }
  };
  return guarded;
}

/** Replaces `globalThis.fetch` with the guarded fetch. Returns an uninstaller. */
export function installSsrfGuard(opts: SsrfGuardOptions = {}): () => void {
  restoreInstalled?.();
  const orig = globalThis.fetch;
  globalThis.fetch = createGuardedFetch(orig, opts);
  restoreInstalled = () => {
    globalThis.fetch = orig;
    restoreInstalled = null;
  };
  return restoreInstalled;
}

export interface NetworkGuardsInput {
  capabilities: readonly string[];
  egress?: { allow?: string[]; enforce?: boolean; sockets?: boolean };
  ssrf?: SsrfGuardOptions;
  unsafe?: { egress?: false; ssrfGuard?: false };
  /** `host:port` the app itself listens on — server code may call its own API. */
  selfHosts?: string[];
  onDeny?: (host: string) => void;
  /** Manifest routes for per-route egress (ROADMAP-2 goal 146). */
  routes?: RouteEgressInput['routes'];
  rootDir?: string;
}

/**
 * What `pledge start` installs on the server's network APIs: the SSRF guard
 * (default on) underneath the egress allowlist (ROADMAP goal 46, when
 * enforced). Returns what was installed and an uninstaller.
 */
export function installRuntimeNetworkGuards(input: NetworkGuardsInput): { ssrf: boolean; egress: { enforce: boolean; allow: string[] }; restore: () => void } {
  const restores: Array<() => void> = [];
  const ssrf = input.unsafe?.ssrfGuard !== false;
  const self = input.selfHosts ?? [];
  if (ssrf) restores.push(installSsrfGuard({ ...input.ssrf, allowHosts: [...(input.ssrf?.allowHosts ?? []), ...self] }));
  const egress = egressDecision({ capabilities: input.capabilities, egress: input.egress, unsafe: input.unsafe, selfHosts: self });
  // Per-route scoping needs the interceptor even when one route's bare `net`
  // switches the global allowlist off: the union is then unrestricted.
  const perRoute = input.unsafe?.egress !== false && !!input.routes?.length && !!input.rootDir;
  if (egress.enforce || perRoute) {
    restores.push(installEgressAllowlist({ allow: egress.enforce ? egress.allow : ['*'], onDeny: input.onDeny, sockets: input.egress?.sockets }));
  }
  if (perRoute) {
    restores.push(installRouteEgressScopes({ routes: input.routes!, rootDir: input.rootDir!, base: [...(input.egress?.allow ?? []), ...self] }));
  }
  return { ssrf, egress, restore: () => { for (const r of restores.reverse()) r(); } };
}
