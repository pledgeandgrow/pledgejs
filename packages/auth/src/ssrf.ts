import { isIP } from 'node:net';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

type IpCategory = 'loopback' | 'private' | 'linkLocal' | 'reserved' | 'public';

/** Strip URL brackets and an IPv6 zone id. */
function stripIpDecorations(raw: string): string {
  let ip = raw.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zone = ip.indexOf('%');
  if (zone !== -1) ip = ip.slice(0, zone);
  return ip;
}

function parseIPv4(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    bytes.push(n);
  }
  return bytes;
}

/** Parse an IPv6 literal (with optional trailing dotted IPv4) into 16 bytes. */
function parseIPv6(ip: string): number[] | null {
  let tail: number[] = [];
  let head = ip;
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const v4 = parseIPv4(ip.slice(lastColon + 1));
    if (!v4) return null;
    tail = v4;
    head = ip.slice(0, lastColon + 1);
    // "::1.2.3.4" -> head "::" ; "64:ff9b::1.2.3.4" -> head "64:ff9b::"
    if (head.endsWith(':') && !head.endsWith('::')) head = head.slice(0, -1);
  }
  const groupsNeeded = 8 - tail.length / 2;
  const toGroups = (s: string): number[] | null => {
    if (s === '') return [];
    const out: number[] = [];
    for (const g of s.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  let groups: number[] | null;
  const dbl = head.indexOf('::');
  if (dbl !== -1) {
    if (head.indexOf('::', dbl + 1) !== -1) return null;
    const left = toGroups(head.slice(0, dbl));
    const right = toGroups(head.slice(dbl + 2));
    if (!left || !right) return null;
    const fill = groupsNeeded - left.length - right.length;
    if (fill < 0) return null;
    groups = [...left, ...new Array<number>(fill).fill(0), ...right];
  } else {
    groups = toGroups(head);
    if (!groups || groups.length !== groupsNeeded) return null;
  }
  const bytes: number[] = [];
  for (const g of groups) bytes.push(g >> 8, g & 255);
  return [...bytes, ...tail];
}

function classifyIPv4(b: number[]): IpCategory {
  const [a, c] = b;
  // 0.0.0.0/8 ("this host") reaches the local machine on most platforms.
  if (a === 127 || a === 0) return 'loopback';
  if (a === 169 && c === 254) return 'linkLocal';
  if (a === 10) return 'private';
  if (a === 172 && c >= 16 && c <= 31) return 'private';
  if (a === 192 && c === 168) return 'private';
  // 100.64.0.0/10: carrier-grade NAT / shared address space.
  if (a === 100 && c >= 64 && c <= 127) return 'private';
  // 198.18.0.0/15: benchmarking networks, often routed internally.
  if (a === 198 && (c === 18 || c === 19)) return 'private';
  // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved (includes 255.255.255.255 broadcast).
  if (a >= 224) return 'reserved';
  return 'public';
}

function classifyIPv6(b: number[]): IpCategory {
  const zeroPrefix = (n: number) => b.slice(0, n).every((x) => x === 0);
  // :: (unspecified) and ::1 (loopback)
  if (zeroPrefix(15) && (b[15] === 0 || b[15] === 1)) return 'loopback';
  // IPv4-mapped ::ffff:a.b.c.d
  if (zeroPrefix(10) && b[10] === 0xff && b[11] === 0xff) return classifyIPv4(b.slice(12));
  // IPv4-compatible ::a.b.c.d (deprecated, still routed by some stacks)
  if (zeroPrefix(12)) return classifyIPv4(b.slice(12));
  // NAT64 well-known prefix 64:ff9b::/96
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 12).every((x) => x === 0)) {
    return classifyIPv4(b.slice(12));
  }
  // 6to4 2002::/16 embeds the IPv4 address in bytes 2..5
  if (b[0] === 0x20 && b[1] === 0x02) return classifyIPv4(b.slice(2, 6));
  // fe80::/10 link-local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return 'linkLocal';
  // fec0::/10 site-local (deprecated) and fc00::/7 unique-local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return 'private';
  if ((b[0] & 0xfe) === 0xfc) return 'private';
  // ff00::/8 multicast
  if (b[0] === 0xff) return 'reserved';
  return 'public';
}

/** Classify an IP literal; unparseable input is treated as reserved (blocked). */
function classifyIp(raw: string): IpCategory {
  const ip = stripIpDecorations(raw);
  const v = isIP(ip);
  if (v === 4) {
    const b = parseIPv4(ip);
    return b ? classifyIPv4(b) : 'reserved';
  }
  if (v === 6) {
    const b = parseIPv6(ip);
    return b ? classifyIPv6(b) : 'reserved';
  }
  return 'reserved';
}

export interface SsrfCheckOptions {
  /** Allow loopback addresses (127.x.x.x) — default: false */
  allowLoopback?: boolean;
  /** Allow private network addresses (10.x, 192.168.x, etc) — default: false */
  allowPrivate?: boolean;
  /** Allow link-local addresses (169.254.x) — default: false */
  allowLinkLocal?: boolean;
  /** Blocklist of domains */
  blocklist?: string[];
  /** Allowlist of domains (if set, only these are allowed) */
  allowlist?: string[];
  /** Timeout for DNS resolution in ms (default: 5000) */
  dnsTimeout?: number;
}

export interface SafeFetchOptions extends SsrfCheckOptions {
  /** Maximum response body size in bytes (default: 10 MiB). Larger responses reject. */
  maxResponseBytes?: number;
  /** Total time budget for the request, including redirects, in ms (default: 30000). */
  timeoutMs?: number;
}

interface ResolvedTarget {
  safe: boolean;
  reason?: string;
  /** Validated addresses to connect to (empty for IP-literal hosts). */
  addresses: { address: string; family: number }[];
}

/**
 * Validate a URL and resolve its host once. The returned addresses are the
 * exact ones that were checked, so callers can pin the connection to them.
 * Resolution failure is reported as unsafe (fail closed).
 */
async function resolveAndCheck(url: string, options: SsrfCheckOptions): Promise<ResolvedTarget> {
  const {
    allowLoopback = false,
    allowPrivate = false,
    allowLinkLocal = false,
    blocklist = [],
    allowlist,
    dnsTimeout = 5000,
  } = options;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { safe: false, reason: 'Invalid URL', addresses: [] };
  }

  // Protocol first: a file:/data: URL has no host to resolve.
  const protocol = parsed.protocol;
  if (protocol !== 'http:' && protocol !== 'https:') {
    return { safe: false, reason: `Protocol ${protocol} not allowed`, addresses: [] };
  }

  const hostname = parsed.hostname;

  if (allowlist && !allowlist.includes(hostname)) {
    return { safe: false, reason: `Hostname ${hostname} not in allowlist`, addresses: [] };
  }

  if (blocklist.includes(hostname)) {
    return { safe: false, reason: `Hostname ${hostname} is blocklisted`, addresses: [] };
  }

  const opts = { allowLoopback, allowPrivate, allowLinkLocal };
  if (isIP(stripBrackets(hostname))) {
    const check = checkIp(hostname, opts);
    return { ...check, addresses: [] };
  }

  let addresses: { address: string; family: number }[];
  try {
    // Loaded here: on Windows, loading it takes a third of a second, and every
    // command and server start would pay for that.
    const { lookup } = await import('node:dns/promises');
    addresses = await withTimeout(lookup(hostname, { all: true }), dnsTimeout);
  } catch {
    return { safe: false, reason: 'DNS resolution failed', addresses: [] };
  }
  if (addresses.length === 0) {
    return { safe: false, reason: 'DNS resolution failed', addresses: [] };
  }
  for (const addr of addresses) {
    const check = checkIp(addr.address, opts);
    if (!check.safe) return { ...check, addresses: [] };
  }
  return { safe: true, addresses };
}

export async function isSafeUrl(
  url: string,
  options: SsrfCheckOptions = {},
): Promise<{ safe: boolean; reason?: string }> {
  const { safe, reason } = await resolveAndCheck(url, options);
  return reason === undefined ? { safe } : { safe, reason };
}

function stripBrackets(h: string): string {
  return h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h;
}

function checkIp(
  ip: string,
  opts: { allowLoopback: boolean; allowPrivate: boolean; allowLinkLocal: boolean },
): { safe: boolean; reason?: string } {
  const category = classifyIp(ip);
  if (category === 'loopback' && !opts.allowLoopback) {
    return { safe: false, reason: 'Loopback address blocked' };
  }
  if (category === 'private' && !opts.allowPrivate) {
    return { safe: false, reason: 'Private network address blocked' };
  }
  if (category === 'linkLocal' && !(opts.allowLinkLocal && opts.allowPrivate)) {
    // 169.254/16 and fe80::/10 were historically treated as both private and
    // link-local, so both opt-ins are needed to reach them.
    return { safe: false, reason: 'Link-local address blocked' };
  }
  if (category === 'reserved') {
    return { safe: false, reason: 'Multicast/reserved address blocked' };
  }
  return { safe: true };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error('DNS timeout')), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const MAX_REDIRECTS = 10;
const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;

export function createSafeFetch(options: SafeFetchOptions = {}): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    if (typeof input === 'object' && !(input instanceof URL) && 'url' in input) {
      // Request object — merge its own method/headers/body with init (init wins).
      const merged: RequestInit = {
        method: init?.method ?? input.method,
        headers: init?.headers ?? input.headers,
        body: init?.body ?? (input.method !== 'GET' && input.method !== 'HEAD' ? await input.arrayBuffer() : undefined),
        signal: init?.signal ?? input.signal,
        redirect: init?.redirect ?? input.redirect,
      };
      return safeRequest(input.url, merged, options, 0, deadline);
    }
    const url = typeof input === 'string' ? input : input.href;
    return safeRequest(url, init, options, 0, deadline);
  };
}

/**
 * Performs an HTTP(S) request with SSRF validation and DNS-rebinding (TOCTOU)
 * pinning. Every redirect hop is re-validated — without that, an allowed URL
 * could 302 to a private/metadata address and bypass the initial check.
 *
 * Pinning is done via the `lookup` socket option rather than URL rewriting:
 * the hostname stays in the URL, so TLS SNI and certificate validation work
 * normally (the previous IP-rewrite approach broke HTTPS cert validation).
 */
async function safeRequest(
  url: string,
  init: RequestInit | undefined,
  options: SafeFetchOptions,
  redirectCount: number,
  deadline: number,
): Promise<Response> {
  // Resolve and validate once, then pin the connection to exactly the
  // addresses that were checked. A second lookup would let a malicious DNS
  // server answer with a safe IP for the check and a private IP (e.g.
  // 169.254.169.254) for the connection.
  const target = await resolveAndCheck(url, options);
  if (!target.safe) {
    throw new Error(`SSRF blocked: ${target.reason}`);
  }

  const parsed = new URL(url);
  const pinned = target.addresses;
  if (!isIP(stripBrackets(parsed.hostname)) && pinned.length === 0) {
    // Never fall back to Node's own resolver for a hostname.
    throw new Error('SSRF blocked: DNS resolution failed');
  }
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error('SSRF fetch timed out');

  return new Promise<Response>((resolve, reject) => {
    const mod = parsed.protocol === 'https:' ? httpsRequest : httpRequest;
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((value, key) => {
        headers[key] = value;
      });
    }

    let settled = false;
    // Assigned right after the request is created; only read from callbacks.
    const timerRef: { current?: ReturnType<typeof setTimeout> } = {};
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      fn();
    };
    const fail = (err: unknown) => finish(() => reject(err));

    const req = mod(
      url,
      {
        method: init?.method ?? 'GET',
        headers,
        // Pin DNS: return the validated IPs for the hostname. The hostname
        // itself stays in the request, so TLS SNI and certificate
        // validation still see the real domain — only the TCP connection
        // goes to the pinned addresses.
        lookup: pinned.length > 0
          ? (
              _host: string,
              opts: { all?: boolean } | undefined,
              cb: (err: Error | null, address: string | import('node:dns').LookupAddress[], family?: number) => void,
            ) => {
              // Node calls lookup with all:true for some connection paths
              // (expecting [{address,family}]) and all:false for others
              // (expecting (address, family)). Handle both.
              if (opts?.all) cb(null, pinned.map((a) => ({ address: a.address, family: a.family })));
              else cb(null, pinned[0].address, pinned[0].family);
            }
          : undefined,
      },
      (res) => {
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
          res.destroy();
          req.destroy();
          fail(new Error(`SSRF fetch response exceeds ${maxBytes} bytes`));
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        res.on('data', (c: Buffer) => {
          received += c.length;
          if (received > maxBytes) {
            res.destroy();
            req.destroy();
            fail(new Error(`SSRF fetch response exceeds ${maxBytes} bytes`));
            return;
          }
          chunks.push(c);
        });
        res.on('error', fail);
        res.on('end', async () => {
          if (settled) return;
          try {
          const body = Buffer.concat(chunks);
          const status = res.statusCode ?? 0;

          // Handle redirects per fetch semantics: 'error' rejects, 'manual'
          // returns the 3xx response, 'follow' (default) re-validates each hop.
          if (status >= 300 && status < 400 && res.headers.location) {
            if (init?.redirect === 'manual') {
              // Fall through to return the 3xx response as-is.
            } else if (init?.redirect === 'error') {
              fail(new Error(`SSRF fetch encountered a redirect (${status})`));
              return;
            } else if (redirectCount >= MAX_REDIRECTS) {
              fail(new Error('SSRF fetch exceeded maximum redirects'));
              return;
            } else {
              // The next hop runs under its own timer against the shared deadline.
              if (timerRef.current) clearTimeout(timerRef.current);
              try {
                const redirectUrl = new URL(res.headers.location, url).href;
                // Per fetch spec, 301/302/303 downgrade non-GET/HEAD to GET.
                const downgrade = status === 301 || status === 302 || status === 303;
                const method = init?.method ?? 'GET';
                // Per fetch spec, drop credentials when the redirect leaves the origin.
                let redirectHeaders = init?.headers;
                if (new URL(redirectUrl).origin !== new URL(url).origin && redirectHeaders) {
                  const h = new Headers(redirectHeaders);
                  h.delete('authorization');
                  h.delete('cookie');
                  h.delete('proxy-authorization');
                  redirectHeaders = h;
                }
                const redirectInit: RequestInit = {
                  ...init,
                  headers: redirectHeaders,
                  method: downgrade && method !== 'GET' && method !== 'HEAD' ? 'GET' : method,
                  body: downgrade && method !== 'GET' && method !== 'HEAD' ? undefined : init?.body,
                };
                const next = await safeRequest(redirectUrl, redirectInit, options, redirectCount + 1, deadline);
                finish(() => resolve(next));
              } catch (err) {
                fail(err);
              }
              return;
            }
          }

          const resHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (value !== undefined) resHeaders.set(key, Array.isArray(value) ? value.join(', ') : String(value));
          }

          const bodiless = status === 101 || status === 204 || status === 205 || status === 304;
          const response = new Response(bodiless ? null : body, {
            status,
            statusText: res.statusMessage,
            headers: resHeaders,
          });
          finish(() => resolve(response));
          } catch (err) {
            fail(err);
          }
        });
      },
    );

    timerRef.current = setTimeout(() => {
      const err = new Error(`SSRF fetch timed out after ${options.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms`);
      req.destroy(err);
      fail(err);
    }, remaining);

    req.on('error', fail);
    // Honour AbortSignal like fetch does.
    const signal = init?.signal;
    if (signal) {
      if (signal.aborted) {
        req.destroy();
        fail(signal.reason ?? new Error('The operation was aborted'));
        return;
      }
      signal.addEventListener('abort', () => {
        req.destroy();
        fail(signal.reason ?? new Error('The operation was aborted'));
      }, { once: true });
    }

    const writeBody = async () => {
      const body = init?.body;
      if (!body) return;
      // Convert any BodyInit to bytes — req.write only accepts
      // string | Buffer | Uint8Array, but BodyInit includes streams,
      // FormData, Blob, ArrayBuffer, URLSearchParams, etc.
      if (typeof body === 'string' || body instanceof Uint8Array) {
        req.write(body);
      } else {
        const bytes = Buffer.from(await new Response(body as BodyInit).arrayBuffer());
        req.write(bytes);
      }
    };

    writeBody()
      .then(() => req.end())
      .catch((err) => {
        req.destroy(err);
        fail(err);
      });
  });
}
