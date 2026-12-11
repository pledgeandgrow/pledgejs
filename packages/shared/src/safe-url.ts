/**
 * `SafeUrl` — a typed URL sink value for redirects, `Location` headers and
 * link helpers (ROADMAP goal 35; extends the open-redirect checks in
 * `pledgestack-auth`'s `open-redirect.ts`).
 *
 * `redirect()` and the `Location`-header builders accept a `SafeUrl` or a
 * same-origin path literal (`'/dashboard'`, typed `SameOriginPath`). A
 * `string` read from a request is neither, so passing `?next=` straight to a
 * redirect is a compile-time error; run it through `safeUrl()` first.
 */

const SAFE_URL: unique symbol = Symbol.for('pledgestack.SafeUrl');

/** A URL validated by `safeUrl()`: same-origin, or on an explicitly allowed origin, http(s) only. */
export interface SafeUrl {
  readonly [SAFE_URL]: true;
  /** The validated URL: a path (`/a?b#c`) for same-origin targets, an absolute href otherwise. */
  readonly href: string;
  toString(): string;
}

/**
 * A same-origin path literal. Accepted by redirect helpers alongside
 * `SafeUrl`; a plain `string` is not assignable to it. Protocol-relative
 * (`//host`) and backslash forms are still rejected at runtime.
 */
export type SameOriginPath = `/${string}`;

/** What redirect/`Location` helpers accept. */
export type RedirectTarget = SafeUrl | SameOriginPath;

export interface SafeUrlOptions {
  /** The app's own origin or the current request URL — relative inputs resolve against it. */
  base: string | URL;
  /** Extra origins (`https://accounts.example.com`) that absolute URLs may point to. */
  allowedOrigins?: readonly string[];
}

/** Thrown by `safeUrl()` for an input that is not a safe redirect/link target. */
export class UnsafeUrlError extends Error {
  readonly status = 400;
  constructor(readonly input: string, readonly reason: string) {
    super(`Unsafe URL rejected (${reason})`);
    this.name = 'UnsafeUrlError';
  }
}

function mint(href: string): SafeUrl {
  return Object.freeze({
    [SAFE_URL]: true as const,
    href,
    toString(): string {
      return href;
    },
  });
}

/** True when `value` was minted by `safeUrl()` / `unsafeUrl()`. */
export function isSafeUrlValue(value: unknown): value is SafeUrl {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[SAFE_URL] === true &&
    typeof (value as { href?: unknown }).href === 'string'
  );
}

function normalizeOrigin(origin: string): string | null {
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Structural rejects that browsers would reinterpret (shared by safeUrl and same-origin paths). */
function structuralReason(input: string): string | null {
  // Backslashes: browsers turn "/\evil.com" and "\\evil.com" into "//evil.com".
  if (input.includes('\\')) return 'backslash';
  // URL parsing silently strips tab/newline and trims C0/space, so
  // "java\tscript:" would become the javascript: scheme.
  // eslint-disable-next-line no-control-regex -- deliberately rejects CTLs that URL parsing strips
  if (/[\x00-\x20\x7f]/.test(input)) return 'control character or whitespace';
  // Protocol-relative: "//evil.com" is an absolute URL to another host.
  if (input.startsWith('//')) return 'protocol-relative URL';
  return null;
}

/**
 * Validates `input` as a redirect/link target and returns a `SafeUrl`.
 *
 * - Relative inputs (`/a`, `a/b`, `?q=1`) resolve against `base` and come back
 *   as a same-origin path (`/a?b#c`).
 * - Absolute inputs must be `http:`/`https:` and on `base`'s origin or one of
 *   `allowedOrigins`.
 * - `javascript:`/`data:`/other schemes, protocol-relative `//host`, any
 *   backslash and any control character or whitespace are rejected.
 *
 * Throws `UnsafeUrlError` (status 400) on rejection; see `trySafeUrl`.
 */
export function safeUrl(input: string, options: SafeUrlOptions): SafeUrl {
  if (typeof input !== 'string' || input.length === 0) throw new UnsafeUrlError(String(input), 'empty');
  const reason = structuralReason(input);
  if (reason) throw new UnsafeUrlError(input, reason);

  const baseOrigin = normalizeOrigin(String(options.base));
  if (!baseOrigin) throw new UnsafeUrlError(input, 'base is not an http(s) URL');

  let parsed: URL;
  try {
    parsed = new URL(input, String(options.base));
  } catch {
    throw new UnsafeUrlError(input, 'unparseable');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeUrlError(input, `scheme ${parsed.protocol} not allowed`);
  }
  if (parsed.username || parsed.password) throw new UnsafeUrlError(input, 'credentials in URL');

  // A scheme-less input (no "x:" prefix) is relative by construction.
  const isAbsolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(input);
  if (!isAbsolute) {
    if (parsed.origin !== baseOrigin) throw new UnsafeUrlError(input, 'relative URL left the origin');
    return mint(parsed.pathname + parsed.search + parsed.hash);
  }

  if (parsed.origin === baseOrigin) return mint(parsed.href);
  const allowed = (options.allowedOrigins ?? []).map(normalizeOrigin).filter((o): o is string => o !== null);
  if (allowed.includes(parsed.origin)) return mint(parsed.href);
  throw new UnsafeUrlError(input, `origin ${parsed.origin} is not allowed`);
}

/** `safeUrl` that returns `null` instead of throwing. */
export function trySafeUrl(input: string, options: SafeUrlOptions): SafeUrl | null {
  try {
    return safeUrl(input, options);
  } catch (err) {
    if (err instanceof UnsafeUrlError) return null;
    throw err;
  }
}

/**
 * Escape hatch: trust `url` without origin checks (still http(s), still no
 * control characters). Listed by `pledge audit`; needs a `// SAFETY:` comment.
 */
export function unsafeUrl(url: string, justification: string): SafeUrl {
  if (typeof justification !== 'string' || justification.trim().length === 0) {
    throw new TypeError('unsafeUrl: a non-empty justification is required');
  }
  const reason = structuralReason(url);
  if (reason) throw new UnsafeUrlError(url, reason);
  if (!url.startsWith('/')) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new UnsafeUrlError(url, 'unparseable');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new UnsafeUrlError(url, `scheme ${parsed.protocol} not allowed`);
    }
  }
  return mint(url);
}

/**
 * Runtime guard for `Location` sinks. Returns the header value for a
 * `SafeUrl` or a same-origin path; throws `UnsafeUrlError` for anything else
 * (an absolute string, `//host`, a backslash path — e.g. from a JavaScript
 * caller that bypassed the types).
 */
export function toLocation(target: RedirectTarget): string {
  if (isSafeUrlValue(target)) return target.href;
  if (typeof target !== 'string') throw new TypeError('redirect target must be a SafeUrl or a same-origin path');
  const reason = structuralReason(target);
  if (reason) throw new UnsafeUrlError(target, reason);
  if (!target.startsWith('/')) {
    throw new UnsafeUrlError(target, 'plain strings must be same-origin paths starting with "/"; use safeUrl() for others');
  }
  return target;
}
