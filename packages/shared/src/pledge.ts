/**
 * Pledge System — Pledge architecture types.
 *
 * Components are server-rendered by default (zero client JS).
 * Use `pledge()` to opt a component into client-side hydration.
 * Use `serverAction()` for type-safe server function calls.
 */

export type PledgeStrategy =
  | 'load'    // Hydrate immediately on page load
  | 'visible' // Hydrate when visible (IntersectionObserver)
  | 'idle'    // Hydrate on requestIdleCallback
  | 'only'    // Skip SSR, render only on client
  | 'media';  // Hydrate when media query matches

export interface PledgeOptions {
  strategy: PledgeStrategy;
  /** Media query for 'media' strategy */
  mediaQuery?: string;
  /** IntersectionObserver root margin for 'visible' strategy */
  rootMargin?: string;
  /** IntersectionObserver threshold for 'visible' strategy */
  threshold?: number;
  /** Optional name for debugging */
  name?: string;
}

export interface PledgeManifestEntry {
  /** Unique pledge ID */
  id: string;
  /** Component module path (for client-side lookup) */
  componentPath: string;
  /** Export name (default or named) */
  exportName: string;
  /** Hydration strategy */
  strategy: PledgeStrategy;
  /** Serialized props */
  props: string;
  /** Media query for 'media' strategy */
  mediaQuery?: string;
  /** IntersectionObserver root margin */
  rootMargin?: string;
  /** IntersectionObserver threshold */
  threshold?: number;
}

export interface PledgeManifest {
  pledges: PledgeManifestEntry[];
}

export interface ServerActionMeta {
  /** Unique action ID */
  id: string;
  /** Function name for debugging */
  name: string;
}

/**
 * Marker attributes injected into DOM for pledge hydration.
 */
export const PLEDGE_MARKER = 'data-pledge-component';
export const PLEDGE_ID = 'data-pledge-id';
export const PLEDGE_STRATEGY = 'data-pledge-strategy';
export const PLEDGE_PROPS = 'data-pledge-props';
export const PLEDGE_MEDIA = 'data-pledge-media';
export const PLEDGE_ROOT_MARGIN = 'data-pledge-root-margin';
export const PLEDGE_THRESHOLD = 'data-pledge-threshold';
export const MANIFEST_SCRIPT_ID = '__pledge_manifest__';
export const ACTION_ENDPOINT = '/__pledge__/action';
/**
 * No-JavaScript form posts to the action endpoint (ROADMAP goal 63): the
 * action id travels in this field (a plain form cannot set headers).
 */
export const FORM_ACTION_FIELD = '$pledge_action';
/** Same-origin path to redirect to after a successful no-JS form post (PRG). */
export const FORM_REDIRECT_FIELD = '$pledge_redirect';
/** Double-submit CSRF token field for no-JS form posts (same name as the kit's `<Form>`). */
export const FORM_CSRF_FIELD = '_csrf';
/**
 * Cookie holding the double-submit CSRF token on plain-HTTP development
 * servers. Browsers refuse `__Host-` cookies without `Secure`, so this is the
 * only name that works there. See {@link csrfCookieName}.
 */
export const FORM_CSRF_COOKIE = '__pledge_csrf';
/**
 * The CSRF cookie whenever it is `Secure` (https, or any request under
 * NODE_ENV=production behind a TLS-terminating proxy). The `__Host-` prefix
 * (Secure, `Path=/`, no `Domain`) stops a sibling subdomain from planting or
 * shadowing it (SECURITY-100 #23, ROADMAP goal 53).
 */
export const FORM_CSRF_HOST_COOKIE = '__Host-pledge_csrf';

/** Whether the CSRF cookie for a request to `url` is (or must be) `Secure`. */
export function csrfCookieSecure(url: URL): boolean {
  return url.protocol === 'https:' || (typeof process !== 'undefined' && process.env?.NODE_ENV === 'production');
}

/** The CSRF cookie name for a request to `url`: `__Host-pledge_csrf` when Secure. */
export function csrfCookieName(url: URL): string {
  return csrfCookieSecure(url) ? FORM_CSRF_HOST_COOKIE : FORM_CSRF_COOKIE;
}

/**
 * The request's CSRF cookie. Only the name {@link csrfCookieName} gives is
 * read: on a Secure request a plain `__pledge_csrf` (which a sibling
 * subdomain could have set) is ignored.
 */
export function readCsrfCookie(cookies: Record<string, string | undefined>, url: URL): string | undefined {
  return cookies[csrfCookieName(url)];
}

/** A decoy form field (tripwires): hidden from people, filled by form-spamming bots. */
export const FORM_DECOY_FIELD = 'pledge_contact_url';
/**
 * Header the client runtime sends with every write it makes, echoing the
 * readable {@link CSRF_HEADER_COOKIE} cookie (double-submit). The server
 * accepts it as same-site proof when a browser, proxy or privacy extension
 * stripped both `Origin` and `Sec-Fetch-Site`.
 */
export const CSRF_HEADER = 'x-pledge-csrf';
/** Readable cookie the server issues on HTML pages; `__Host-` prefixed when Secure. */
export const CSRF_HEADER_COOKIE = 'pledge_ct';

/** The CSRF header token for this page (browser only): the `pledge_ct` cookie value, or undefined. */
export function csrfHeaderToken(cookieString?: string): string | undefined {
  const jar = cookieString ?? (typeof document !== 'undefined' ? document.cookie : '');
  for (const part of jar.split(';')) {
    const eq = part.indexOf('=');
    const name = part.slice(0, eq).trim();
    if (name === `__Host-${CSRF_HEADER_COOKIE}` || name === CSRF_HEADER_COOKIE) {
      const value = part.slice(eq + 1).trim();
      if (/^[A-Za-z0-9_-]{16,128}$/.test(value)) return value;
    }
  }
  return undefined;
}

const MASK_PREFIX = 'm1.';
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));

/**
 * A CSRF token as rendered into a page: XORed with a fresh random mask, so
 * the bytes differ on every response while the token stays the same. With
 * compression on, an attacker who reflects guesses into the page (BREACH)
 * learns nothing from response lengths. `validateCsrfToken` unmasks.
 */
export function maskCsrfToken(token: string): string {
  if (!token || token.startsWith(MASK_PREFIX)) return token;
  const raw = new TextEncoder().encode(token);
  const mask = new Uint8Array(raw.length);
  globalThis.crypto.getRandomValues(mask);
  return `${MASK_PREFIX}${toHex(mask)}.${toHex(raw.map((b, i) => b ^ mask[i]))}`;
}

/** The token a masked value carries (a plain token is returned as is); undefined when malformed. */
export function unmaskCsrfToken(value: string | undefined): string | undefined {
  if (!value || !value.startsWith(MASK_PREFIX)) return value;
  const [mask, xored] = value.slice(MASK_PREFIX.length).split('.');
  if (!mask || !xored || mask.length !== xored.length || !/^[0-9a-f]+$/.test(mask + xored)) return undefined;
  const m = fromHex(mask);
  return new TextDecoder().decode(fromHex(xored).map((b, i) => b ^ m[i]));
}

/** Headers for a same-origin write from the browser: the CSRF header when the page has a token. */
export function csrfHeaders(): Record<string, string> {
  const token = csrfHeaderToken();
  return token ? { [CSRF_HEADER]: token } : {};
}

// Client navigation reads the page's route data; re-exported here so this
// browser-safe module covers everything the client imports.
export { extractRouteData, pagePropsFromData } from './page-data';
