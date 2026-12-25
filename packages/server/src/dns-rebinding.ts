/**
 * DNS rebinding protection: the server answers only to its own names. A page
 * on evil.example that points its name at this server's address reaches it
 * with `Host: evil.example`, and would read the answers as its own.
 * `pledge dev` and `pledge start` use `createHostCheck`.
 */
import { isIP } from 'node:net';
import type { PledgeConfig } from 'pledgestack-shared';

export interface DnsRebindingOptions {
  /** Allowed hosts (default: ['localhost', '127.0.0.1']) */
  allowedHosts?: string[];
  /** Whether to block requests with non-allowed hosts (default: true in dev) */
  blockDisallowed?: boolean;
}

const DEFAULT_ALLOWED_HOSTS = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'];

/** Host header without port; keeps bracketed IPv6 literals ("[::1]:3000" -> "[::1]"). */
function hostNameOf(hostHeader: string): string {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end === -1 ? h : h.slice(0, end + 1);
  }
  return h.split(':')[0];
}

/**
 * Validate the Host header against an allowlist.
 * Returns true if the host is allowed, false otherwise.
 */
export function validateHost(
  hostHeader: string | undefined,
  options: DnsRebindingOptions = {},
): boolean {
  const allowedHosts = options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS;
  const blockDisallowed = options.blockDisallowed ?? true;

  if (!blockDisallowed) return true;

  if (!hostHeader) return false;

  const host = hostNameOf(hostHeader);

  return allowedHosts.includes(host);
}

/** The host name of a URL, or null. */
function hostOfUrl(url: string | undefined): string | null {
  try {
    return url ? new URL(url).hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Whether the config names a host, so that `pledge start` can check it. */
export function knowsOwnHosts(config: Pick<PledgeConfig, 'siteUrl' | 'allowedHosts'>): boolean {
  return hostOfUrl(config.siteUrl) !== null || (config.allowedHosts?.length ?? 0) > 0;
}

/**
 * The check for one listener: true when it answers to this `Host` header.
 *
 * - `siteUrl`'s host, with and without `www.`, and `config.allowedHosts`
 *   (`*.example.com` is every name below it, `*` turns the check off);
 * - the name the server was started on, `localhost` and names below it;
 * - any IP address: the attack needs a name, and load balancers use addresses.
 *
 * In production also a name without a dot (`app:3000`): proxies send their name
 * for this server, and nobody can register one. An app that names no host of
 * its own is not checked there; `pledge start` warns about it.
 */
export function createHostCheck(
  config: Pick<PledgeConfig, 'siteUrl' | 'allowedHosts'>,
  options: { isDev: boolean; bindHostname?: string; onionAddress?: string },
): (hostHeader: string | undefined) => boolean {
  const exact = new Set<string>(['localhost']);
  const below = ['.localhost'];
  let any = !options.isDev && !options.onionAddress && !knowsOwnHosts(config);
  const site = hostOfUrl(config.siteUrl);
  if (site) exact.add(site).add(site.startsWith('www.') ? site.slice(4) : `www.${site}`);
  const onion = hostOfUrl(options.onionAddress);
  if (onion) exact.add(onion);
  if (options.bindHostname) exact.add(options.bindHostname.toLowerCase());
  for (const entry of config.allowedHosts ?? []) {
    const name = entry.trim().toLowerCase().replace(/\.$/, '');
    if (name === '*') any = true;
    else if (name.startsWith('*.')) below.push(name.slice(1));
    else exact.add(name);
  }
  return (hostHeader) => {
    if (any) return true;
    // No browser leaves it out; HTTP/1.0 health checks do.
    if (!hostHeader) return !options.isDev;
    const host = hostNameOf(hostHeader).replace(/\.$/, '');
    return exact.has(host)
      || below.some((end) => host.endsWith(end) && host.length > end.length)
      || isIP(host.replace(/^\[|\]$/g, '')) !== 0
      || (!options.isDev && /^[a-z0-9_-]+$/.test(host));
  };
}

/** What a refused visitor or a developer reads (421 Misdirected Request). */
export const WRONG_HOST = 'This server does not answer to this host name.';

/** Tells the operator which name was refused: each once, and not without end (a client chooses them). */
export function createHostLog(log: (message: string) => void = console.warn): (hostHeader: string | undefined) => void {
  const told = new Set<string>();
  return (hostHeader) => {
    const host = JSON.stringify(hostNameOf(hostHeader ?? '').slice(0, 100));
    if (told.size >= 20 || told.has(host)) return;
    told.add(host);
    log(`[pledgestack] Refused a request for the host ${host}. If it is a name of this app, add it to allowedHosts in pledge.config.ts.`);
  };
}

/**
 * DNS rebinding protection middleware.
 * Blocks requests with disallowed Host headers.
 */
export function dnsRebindingMiddleware(options: DnsRebindingOptions = {}) {
  const allowedHosts = options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS;
  const blockDisallowed = options.blockDisallowed ?? true;

  return {
    name: 'pledgestack-dns-rebinding',
    onRequest(req: { headers: Record<string, string> }): { blocked: boolean; reason?: string } {
      if (!blockDisallowed) return { blocked: false };

      const host = req.headers['host'];
      if (!host) {
        return { blocked: true, reason: 'Missing Host header' };
      }

      const hostName = hostNameOf(host);
      if (!allowedHosts.includes(hostName)) {
        return { blocked: true, reason: `Disallowed host: ${hostName}` };
      }

      return { blocked: false };
    },
  };
}

/**
 * Get the recommended bind address for dev mode.
 * Uses 127.0.0.1 to prevent external access by default.
 */
export function getDevBindAddress(): { hostname: string; port: number } {
  return {
    hostname: '127.0.0.1',
    port: 3000,
  };
}
