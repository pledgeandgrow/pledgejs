/**
 * The origin a Node request is given. It feeds the CSRF origin check and the
 * same-origin redirect and rewrite checks.
 *
 * SECURITY-100 #35: it never comes from the request. Neither the Host header
 * nor a forwarded host is read: a client-chosen host would flow into absolute
 * URLs the app builds (password-reset links, redirects). The operator's
 * `config.siteUrl` is used when set; otherwise the configured bind address.
 * Behind a proxy or on `0.0.0.0`, set `siteUrl` so the checks compare
 * against the public origin.
 *
 * `pledge dev` runs on the bind address whatever `siteUrl` says (it is given
 * no `siteUrl` here); see `trustedOrigins`.
 */
import type { PledgeConfig } from 'pledgestack-shared';

export interface RequestOriginInput {
  /** `https` when the server itself terminates TLS. */
  scheme: 'http' | 'https';
  siteUrl?: string;
  bindHostname: string;
  port: number;
}

export function requestOrigin(input: RequestOriginInput): string {
  if (input.siteUrl) {
    try {
      return new URL(input.siteUrl).origin;
    } catch {
      // validateConfig reports a bad siteUrl; fall back to the bind address.
    }
  }
  // IPv6 literals need brackets in a URL (`http://[::1]:3000`); unbracketed,
  // every requestUrl() on this origin threw and each request was a 500.
  const host = input.bindHostname.includes(':') && !input.bindHostname.startsWith('[')
    ? `[${input.bindHostname}]`
    : input.bindHostname;
  return `${input.scheme}://${host}:${input.port}`;
}

/**
 * The request URL on `origin`. Only the path and query of the request target
 * are used: an absolute-form target (`GET http://other-host/x HTTP/1.1`) must
 * not replace the origin, and a target starting with `//` stays a path.
 */
export function requestUrl(rawUrl: string | undefined, origin: string): URL {
  let target = rawUrl ?? '/';
  if (!target.startsWith('/')) {
    try {
      const abs = new URL(target);
      target = `${abs.pathname}${abs.search}`;
    } catch {
      target = '/';
    }
  }
  return new URL(`${origin}${target}`);
}

/**
 * The origins a form post or a WebSocket may come from: the request's own.
 * In dev also those of `siteUrl` and `allowedHosts`, for a tunnel or another
 * name that leads to this machine. In production `allowedHosts` answers under
 * a name but does not trust forms from it. A request through the onion
 * service keeps to the onion address.
 */
export function trustedOrigins(own: string, config: Pick<PledgeConfig, 'siteUrl' | 'onion' | 'allowedHosts'>, isDev: boolean): string[] {
  const origin = (url: string | undefined): string | null => {
    try {
      return url ? new URL(url).origin : null;
    } catch {
      return null;
    }
  };
  const mine = origin(own) ?? own;
  if (!isDev || mine === origin(config.onion?.address)) return [mine];
  const { protocol, port } = new URL(mine);
  const named = (config.allowedHosts ?? []).filter((name) => !name.includes('*'))
    .flatMap((name) => [origin(`${protocol}//${name}${port && `:${port}`}`), origin(`https://${name}`)]);
  return [...new Set([mine, origin(config.siteUrl), ...named].filter((o): o is string => o !== null))];
}
