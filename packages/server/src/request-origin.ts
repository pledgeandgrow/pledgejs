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
 */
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
