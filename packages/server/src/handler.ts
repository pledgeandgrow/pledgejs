import { ONION_PEER_PREFIX, onionClientIdentifier } from './onion';
import { resolveTripwires } from './tripwire';
import { join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { notFoundOwners } from './not-found-owner';
import type { PledgeConfig, PledgeResponse, MiddlewareResult, ResolvedRoute, PledgeRequest, PluginRenderContext, BundlerAdapter, RenderSecurity } from 'pledgestack-shared';
import { extractLocale, scanAppDir, resolveRoutes, createRouter, renderSSR, renderNotFound } from 'pledgestack-core';
import { getIsr, setIsr, invalidateIsr, isRevalidating, markRevalidating } from 'pledgestack-core';
import { maybeRenderOgResponse } from './og-response';
import { renderRSCToHTML } from 'pledgestack-core';
import { renderRSCStream } from 'pledgestack-core';
import { renderSSRStream } from 'pledgestack-core';
import { initRenderer, isHtmlRenderer } from 'pledgestack-core';
import { applyScriptSecurity, generateCspNonce } from 'pledgestack-core';
import { devRouteAssetsAsRouteAssets, injectRouteAssets, injectRouteAssetsStream, pageAssetsFor, type RouteAssets } from './route-assets';
import { devErrorPayload, devErrorScriptTag } from './dev-overlay';
import { egressScopeHook } from './egress-hook';
import { accessEvidenceEnabled, createAccessEvidenceRecorder } from './access-evidence';
import { resolveClientIdentifier } from './trusted-proxy';
import type { PageModule, LayoutModule, RouteHandlerModule, MiddlewareModule, LoadingModule, ErrorModule, NotFoundModule, HeadModule, TemplateModule } from 'pledgestack-core';
import type { RouteTree } from 'pledgestack-core';
import { createModuleLoader, type ModuleLoader } from './module-loader';
import { setRequestContext, clearRequestContext, getSigningSecret, hasConfiguredSecret, runWithRequestContext, usedRequestData } from './server-utils';
import { createMatcher } from './middleware-matcher';
import { trustedOrigins } from './request-origin';
import { getServerAction } from './actions';
import { dispatchServerFn, hasServerFn } from './server-fn';
import { ACTION_ENDPOINT, FORM_ACTION_FIELD, FORM_REDIRECT_FIELD, FORM_CSRF_FIELD, FORM_DECOY_FIELD, CSRF_HEADER, CSRF_HEADER_COOKIE, ACCESS_CHECKS_SLOT, maskCsrfToken, readCsrfCookie, type AccessCheck } from 'pledgestack-shared';
import { PluginRunner, PLEDGE_API_ROUTE } from 'pledgestack-shared';
import type { WsRouteHandler } from './ws-upgrade';
import { isNoindex } from 'pledgestack-sitemap';
import { tryServeSeoRoute } from './seo-routes';
import { tryServeOgImage } from './og-image';
import { loadAppModule } from './app-module';
import { CspReportCollector, cspReportFile, parseCspReports } from './csp-reports';
import { generateETag, isETagMatch } from './etag';
import { validateRedirect, validateOrigin, isSameSiteRequest, deepSanitize, validateCsrfToken } from 'pledgestack-auth';
import { errorPage } from './error-page';
import { randomBase64, hmacSha256Hex, sha256Hex, timingSafeEqualStr, setImageVersions, setPledgeAssetManifest, requestInput, guardRequest, markFormValues, checkPageInput, type RawInputPolicy, ipForLog, scrubError, scrubSensitiveText, withRawSearch, isControlFlowError, compileRedirects, findRedirect, withSearch, canonicalPath } from 'pledgestack-shared';
import { corsMiddleware, isPreflightRequest, DEFAULT_CORS_CONFIG, type CorsConfig } from './cors';
import { setBruteForceStore, type BruteForceCheckResult } from './safety-net';
import { isAuthPath, SignInGate } from './sign-in-guard';
import { requestTimeoutMs } from './env-limits';
import { showErrorDetails } from './error-details';

/**
 * ROADMAP-2 goals 163/166: a request's server error is logged with emails,
 * tokens and IP addresses scrubbed, and reported to the configured error
 * tracker (if any) without request bodies, cookies or credentials.
 */
function logRequestError(label: string, err: unknown, req: { method: string; url: URL; headers: Record<string, string>; body?: unknown }, config: PledgeConfig): void {
  const ip = config.unsafe?.fullIpLogging === true ? 'full' : config.logging?.ip === 'omit' ? 'omit' : 'truncate';
  const shown = err instanceof Error ? scrubError(err, { ip }) : typeof err === 'string' ? scrubSensitiveText(err, { ip }) : err;
  // The same reference the visitor's error page and the X-Request-Id header show.
  const reference = (req as TransportRequest)._pledgeReq?.headers['x-request-id'];
  console.error(`[pledgestack] ${label}${reference ? ` (request ${reference})` : ''}:`, shown);
  void import('./observability')
    .then((o) => o.reportRequestError(err, { method: req.method, url: req.url, headers: req.headers, body: req.body ?? undefined }))
    .catch(() => undefined);
}

/**
 * Decide whether a state-changing request passes the CSRF check. It does with
 * a same-origin signal: `Sec-Fetch-Site: same-origin` (or `none`), or an
 * `Origin` of this site.
 *
 * Without cookies:
 *   - a client that sends neither header is not a browser on another site
 *     (a webhook, a script with an API key): allowed;
 *   - a browser on another site is refused all the same. It could sign the
 *     visitor in to the attacker's account, or use the visitor's network. An
 *     origin in `cors.origins` may (`corsOrigins`, API routes only).
 *
 * With cookies and neither header the request cannot be confirmed and needs
 * the header token (fail-closed).
 */
function passesCsrf(headers: Record<string, string>, siteOrigins: string[], cookies: Record<string, string> = {}, corsOrigins: string[] = []): boolean {
  if (isSameSiteRequest(headers)) return true;
  const origin = headers['origin'] ?? headers['Origin'];
  if (origin && validateOrigin(origin, siteOrigins)) return true;
  const hasCookies = !!(headers['cookie'] ?? headers['Cookie']);
  if (!hasCookies) {
    if (!origin && !headers['sec-fetch-site']) return true;
    return !!origin && (corsOrigins.includes('*') || validateOrigin(origin, corsOrigins));
  }
  if (origin) return false;
  // Neither Origin nor Sec-Fetch-Site: an old client, a proxy or a privacy
  // extension stripped them. A cross-site page can neither read our cookie
  // nor send a custom header without a CORS preflight, so a header token
  // equal to the readable pledge_ct cookie (double-submit) still proves the
  // write came from our own pages. The cookie is __Host- prefixed when Secure,
  // so a sibling subdomain cannot plant one.
  if (headers['sec-fetch-site']) return false;
  const sent = headers[CSRF_HEADER];
  const want = cookies[`__Host-${CSRF_HEADER_COOKIE}`] ?? cookies[CSRF_HEADER_COOKIE];
  return !!sent && !!want && validateCsrfToken(want, sent);
}

const warnedPersonalIsr = new Set<string>();
/** Once per route: a page exports `revalidate` but its render reads per-visitor input. */
function warnPersonalIsr(routeFile: string): void {
  if (warnedPersonalIsr.has(routeFile)) return;
  warnedPersonalIsr.add(routeFile);
  console.warn(
    `[pledgestack] ${routeFile} exports revalidate but reads cookies, headers or other per-visitor input; ` +
      'it is rendered per request and never cached (a cached copy would show one visitor\'s page to everyone).',
  );
}

/** Read a page module's ISR revalidate interval (seconds), or 0 if none. */
function getRevalidateSeconds(mod: unknown): number {
  const m = mod as { revalidate?: unknown; metadata?: { revalidate?: unknown } } | undefined;
  const r = typeof m?.revalidate === 'number' ? m.revalidate : m?.metadata?.revalidate;
  return typeof r === 'number' && r > 0 ? r : 0;
}

/** Extract the best-available client identifier for rate limiting / lockout. */
function clientIdentifier(
  headers: Record<string, string>,
  config: PledgeConfig,
  remoteAddress?: string,
): string {
  // Forwarding headers are only honored from a trusted peer — otherwise a
  // direct client can spoof X-Forwarded-For per request and get a fresh
  // rate-limit/lockout bucket every time. See trusted-proxy.ts.
  // Onion visitors all arrive from 127.0.0.1: they are told apart by Tor circuit (onion.ts).
  if (remoteAddress?.startsWith(ONION_PEER_PREFIX)) return onionClientIdentifier(remoteAddress);
  return resolveClientIdentifier(headers, remoteAddress, config.trustedProxies);
}

/** What a request carries for its answer. */
type RequestState = PledgeRequest & {
  _responseHeaders?: Record<string, string>;
  _responseCookies?: Record<string, string>;
  /** Those of `_responseHeaders` the middleware set. */
  _middlewareHeaders?: Record<string, string>;
  /** What reading unchecked input does, and the matched route's file for the message. */
  _rawInput?: RawInputPolicy;
  _routeFile?: string;
};

/** Headers that belong to a request or to one connection: credentials, the client's address, framing. */
const REQUEST_ONLY_HEADERS = /^(?:cookie|authorization|proxy-.*|host|forwarded|x-forwarded-.*|x-real-ip|.*-connecting-ip|true-client-ip|x-client-ip|connection|keep-alive|te|trailer|transfer-encoding|upgrade|content-length)$/i;

/** Middleware's `responseHeaders`, without request headers: `{ ...req.headers }` must not show a visitor's cookie. */
function responseHeadersOf(result: MiddlewareResult): Record<string, string> {
  return Object.fromEntries(Object.entries(result.responseHeaders ?? {}).filter(([name]) => !REQUEST_ONLY_HEADERS.test(name)));
}

/** Standard RateLimit-* headers (draft spec) alongside Retry-After. */
function rateLimitHeaders(maxTokens: number, result: { remaining?: number; retryAfterMs: number }): Record<string, string> {
  const retryAfterSecs = Math.ceil(result.retryAfterMs / 1000);
  return {
    'RateLimit-Limit': String(maxTokens),
    'RateLimit-Remaining': String(Math.max(0, Math.floor(result.remaining ?? 0))),
    'RateLimit-Reset': String(retryAfterSecs),
    'Retry-After': String(retryAfterSecs),
  };
}

/**
 * Cookie name carrying the action-endpoint token. Not `__Host-`-prefixed:
 * the prefix would force Secure and break enforcement on plain-HTTP
 * deployments that still want it.
 *
 * Token format (v2): `v2.<issuedMs>.<hmac>` where the HMAC covers
 * `pledge-action-endpoint|v2|<iat>|<binding>` and `binding` is a SHA-256 of
 * the request's principal cookies (session and CSRF, either spelling).
 * A leaked token therefore can't be replayed from a different principal's
 * jar, and it self-expires after ACTION_TOKEN_MAX_AGE_MS — while staying
 * fully stateless and safe to issue on shared/ISR-cached HTML (the cookie
 * is re-issued per response, never baked into markup).
 * v1 static-format tokens are rejected outright: accepting them would make
 * the session binding optional and defeat the upgrade.
 */
const ACTION_TOKEN_COOKIE = 'pledge_at';
/**
 * SECURITY-100 C-23 / ROADMAP goal 53: whenever the token cookie is issued
 * with `Secure` (https requests, or any request under NODE_ENV=production)
 * it carries the `__Host-` prefix — Secure, `Path=/`, no `Domain` — so a
 * sibling subdomain cannot plant or shadow it. Plain-HTTP (non-production)
 * deployments keep the plain `pledge_at` name, since browsers refuse
 * `__Host-` cookies without Secure.
 */
const ACTION_TOKEN_HOST_COOKIE = '__Host-pledge_at';

/**
 * Whether the framework's own cookies are (or must be) `Secure`, and so
 * `__Host-` prefixed, for this request.
 *
 * - `https:` and production: always.
 * - `http://….onion`: Tor Browser treats onion addresses as secure contexts.
 * - `http://localhost` (and 127.0.0.1, [::1], *.localhost): Chrome and
 *   Firefox treat loopback as secure and keep Secure cookies there, so plain
 *   `pledge dev` uses the exact cookie names production uses. Safari (and
 *   every iOS browser, all WebKit) drops them, so those keep the plain names;
 *   `pledge dev --https` gives them production names too.
 */
export function cookiesSecureFor(url: URL, headers: Record<string, string | undefined> = {}): boolean {
  if (url.protocol === 'https:' || url.hostname.endsWith('.onion') || process.env.NODE_ENV === 'production') return true;
  return isLoopbackHost(url.hostname) && !isWebKitOnly(headers['user-agent']);
}

/** localhost, *.localhost, 127.0.0.0/8 and [::1]: hosts browsers treat as potentially trustworthy. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || /^127(?:\.\d{1,3}){3}$/.test(h) || h === '[::1]' || h === '::1';
}

let warnedWebKitLoopback = false;
/** Once per process: Safari on plain http://localhost keeps no Secure cookie, sign-in included. */
function warnWebKitLoopback(req: { url: URL; headers: Record<string, string> }): void {
  if (warnedWebKitLoopback || process.env.NODE_ENV === 'production' || req.url.protocol !== 'http:') return;
  if (!isLoopbackHost(req.url.hostname) || !isWebKitOnly(req.headers['user-agent'])) return;
  warnedWebKitLoopback = true;
  console.warn('[pledgestack] Safari keeps no Secure cookies on http://localhost, so sign-in will not stick. Run `pledge dev --https` (Chrome and Firefox work either way).');
}

/** Safari, or any iOS browser (all WebKit): keeps no Secure cookies from http://localhost. */
function isWebKitOnly(ua: string | undefined): boolean {
  return !!ua && /AppleWebKit\//.test(ua) && !/(?:Chrome|Chromium|Edg|OPR)\//.test(ua);
}

/** Masks the value of every unmasked `<input name="_csrf">` in an HTML document. */
export function maskCsrfFields(html: string): string {
  return html.replace(/<input\b[^>]*>/gi, (tag) => {
    if (!new RegExp(`\\bname=["']${FORM_CSRF_FIELD}["']`).test(tag)) return tag;
    return tag.replace(/\bvalue=(["'])([A-Za-z0-9_-]{16,512})\1/, (_m, q: string, v: string) => `value=${q}${maskCsrfToken(v)}${q}`);
  });
}

/** Whether this request's action-token cookie is (or must be) `Secure`. */
function actionTokenSecure(req: { url: URL; headers: Record<string, string> }): boolean {
  return cookiesSecureFor(req.url, req.headers);
}

/** The action-token cookie name for a request: `__Host-pledge_at` when Secure. */
function actionTokenCookieName(req: { url: URL; headers: Record<string, string> }): string {
  return actionTokenSecure(req) ? ACTION_TOKEN_HOST_COOKIE : ACTION_TOKEN_COOKIE;
}
const ACTION_TOKEN_VERSION = 'v2';
const ACTION_TOKEN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// Both session-cookie spellings: `__Host-pledge_session` (Secure default,
// SECURITY-100 C-23) and the legacy `__pledge_session` (plain-HTTP / Domain
// opt-outs). Including both keeps the binding stable across the rename.
const ACTION_TOKEN_BIND_COOKIES = ['__Host-pledge_session', '__pledge_session', '__Host-pledge_csrf', '__pledge_csrf'] as const;

/**
 * Binding digest for the request's principal cookies. Requests without any
 * of the bound cookies get the anonymous binding ('') — an anonymous token
 * carries no privilege anyway, and there is nothing to bind it to.
 */
function actionTokenBinding(cookies: Record<string, string | undefined>): string {
  const parts = ACTION_TOKEN_BIND_COOKIES.map((n) => cookies[n] ?? '');
  if (parts.every((p) => p === '')) return '';
  return sha256Hex(parts.join('|'));
}

/** Issue a v2 session-bound action token for an HTML response. */
function issueActionToken(cookies: Record<string, string | undefined>): string {
  const iat = Date.now();
  const mac = hmacSha256Hex(
    getSigningSecret(),
    `pledge-action-endpoint|v2|${iat}|${actionTokenBinding(cookies)}`,
  );
  return `v2.${iat}.${mac}`;
}

/**
 * The request's cookies updated with the token-binding cookies this response
 * sets (`Set-Cookie` in `cookies` or a raw header); a deletion (`Max-Age=0`
 * or an empty value) clears the entry.
 */
function withResponseCookies(
  cookies: Record<string, string | undefined>,
  setCookies: readonly string[],
  headers: Record<string, string>,
): Record<string, string | undefined> {
  const raw = [...setCookies];
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === 'set-cookie' && typeof v === 'string') raw.push(v);
  const out = { ...cookies };
  for (const c of raw) {
    const first = c.split(';')[0];
    const eq = first.indexOf('=');
    if (eq < 1) continue;
    const name = first.slice(0, eq).trim();
    if (!(ACTION_TOKEN_BIND_COOKIES as readonly string[]).includes(name)) continue;
    let value = first.slice(eq + 1).trim();
    try {
      value = decodeURIComponent(value); // parseCookies hands the endpoint decoded values
    } catch {
      // keep the raw value
    }
    out[name] = value === '' || /;\s*max-age=0\b/i.test(c) ? undefined : value;
  }
  return out;
}

/** Verify a v2 action token against the request's own principal cookies. */
function verifyActionToken(token: string | undefined, cookies: Record<string, string | undefined>): boolean {
  if (!token) return false;
  const [version, iatRaw, mac] = token.split('.');
  if (version !== ACTION_TOKEN_VERSION || !iatRaw || !mac) return false;
  const iat = Number(iatRaw);
  const now = Date.now();
  if (!Number.isSafeInteger(iat) || iat > now || now - iat > ACTION_TOKEN_MAX_AGE_MS) return false;
  const expected = hmacSha256Hex(
    getSigningSecret(),
    `pledge-action-endpoint|v2|${iat}|${actionTokenBinding(cookies)}`,
  );
  return timingSafeEqualStr(mac, expected);
}

/**
 * Action-arg caps applied BEFORE the body is parsed (goal B-13): the raw
 * body is byte-bounded, the parsed args array is count-bounded, and the
 * JSON tree is depth-bounded so `deepSanitize`'s recursion can't be pushed
 * into stack exhaustion by a deeply nested payload.
 */
const MAX_ACTION_BODY_BYTES = 256 * 1024;
const MAX_ACTION_ARGS = 16;
const MAX_ACTION_ARG_DEPTH = 10;

/** Deepest object/array nesting in a JSON-shaped value (primitives = 0). */
function jsonDepth(value: unknown, depth = 0): number {
  if (depth > MAX_ACTION_ARG_DEPTH || value === null || typeof value !== 'object') return depth;
  let max = depth;
  for (const v of Array.isArray(value) ? value : Object.values(value)) {
    max = Math.max(max, jsonDepth(v, depth + 1));
    if (max > MAX_ACTION_ARG_DEPTH) break;
  }
  return max;
}

/**
 * Forensics hook (goal B-20): `config.actionAudit` receives one event per
 * terminal action-endpoint outcome. Exceptions from the hook are swallowed —
 * an audit sink must never break the request it observes.
 */
function emitActionAudit(
  config: PledgeConfig,
  event: {
    actionId: string;
    kind: 'server-fn' | 'action' | 'unknown';
    clientIdentifier: string;
    ok: boolean;
    status: number;
    durationMs: number;
  },
): void {
  try {
    if (!config.actionAudit) return;
    // ROADMAP goal 58: audit events carry a truncated address by default.
    config.actionAudit({ ...event, clientIdentifier: ipForLog(event.clientIdentifier, config) ?? '' });
  } catch {
    // Audit sinks must not break requests.
  }
}

/**
 * Validates a redirect() destination. Relative paths and same-origin URLs
 * are always allowed; external hosts need config.allowedRedirects. Returns
 * the sanitized destination or a 400 response — never an unvalidated URL.
 */
function redirectResponse(
  destination: string,
  status: number,
  config: PledgeConfig,
  origin: string,
): PledgeResponse {
  const safe = validateRedirect(destination, { origin, allowedHosts: config.allowedRedirects });
  if (!safe) {
    return { status: 400, headers: { 'Content-Type': 'text/plain' }, body: 'Invalid redirect destination' };
  }
  return { status, headers: { Location: safe }, body: null };
}

/**
 * ROADMAP goal 63: parses a no-JS form post to the action endpoint
 * (urlencoded or multipart) with the same byte cap as JSON action bodies.
 */
async function parseActionForm(body: unknown, contentType: string): Promise<{ form: FormData } | PledgeResponse> {
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf-8') : Buffer.isBuffer(body) ? body : Buffer.alloc(0);
  if (bytes.length > MAX_ACTION_BODY_BYTES) return formErrorResponse(413, 'The form submission is too large.');
  try {
    const form = await new Request('http://localhost/', { method: 'POST', headers: { 'content-type': contentType }, body: new Uint8Array(bytes) }).formData();
    return { form };
  } catch {
    return formErrorResponse(400, 'The form submission could not be read.');
  }
}

/**
 * Parses an API route body for a `defineApiRoute` handler, which reads
 * `req.body` / `req.input.body` instead of a Web Request. JSON and
 * urlencoded bodies have prototype-pollution keys stripped; multipart
 * becomes FormData; anything else stays text. `null` means unreadable.
 */
async function parseApiRouteBody(body: unknown, contentType: string): Promise<{ value: unknown } | null> {
  if (body == null) return { value: undefined };
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf-8') : Buffer.isBuffer(body) ? body : null;
  if (!bytes) return { value: body };
  if (bytes.length === 0) return { value: undefined };
  const type = contentType.split(';')[0]!.trim().toLowerCase();
  try {
    if (type === 'application/json' || type.endsWith('+json')) {
      return { value: deepSanitize(JSON.parse(bytes.toString('utf-8')) as unknown) };
    }
    if (type === 'application/x-www-form-urlencoded') {
      return { value: markFormValues(deepSanitize(Object.fromEntries(new URLSearchParams(bytes.toString('utf-8'))))) };
    }
    if (type === 'multipart/form-data') {
      const form = await new Request('http://localhost/', { method: 'POST', headers: { 'content-type': contentType }, body: new Uint8Array(bytes) }).formData();
      return { value: form };
    }
  } catch {
    // Malformed JSON, or nesting deep enough to exhaust the stack.
    return null;
  }
  return { value: bytes.toString('utf-8') };
}

/** Converts a `defineApiRoute` result into the Web Response the dispatcher post-processes. */
function pledgeToWebResponse(res: PledgeResponse): Response {
  const headers = new Headers(res.headers);
  for (const c of res.cookies ?? []) headers.append('Set-Cookie', c);
  const nullBody = res.status === 101 || res.status === 204 || res.status === 205 || res.status === 304;
  let body: BodyInit | null = null;
  if (!nullBody && res.body != null) {
    body = res.isBase64 && typeof res.body === 'string' ? new Uint8Array(Buffer.from(res.body, 'base64')) : res.body;
  }
  return new Response(body, { status: res.status, headers });
}

/** Plain HTML error page for a no-JS form post (no request data echoed). */
function formErrorResponse(status: number, message: string): PledgeResponse {
  return {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    // `message` is always a framework constant — never request data.
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${status}</title></head><body><h1>${status}</h1><p>${message}</p><p><a href="/">Home</a></p></body></html>`,
  };
}

/**
 * 303 See Other after a successful no-JS form post: to the form's
 * `$pledge_redirect` field, else back to the same-origin page that posted
 * it (Referer), else `/`. Only same-origin destinations are used.
 */
function formRedirect(target: string | undefined, headers: Record<string, string>, origin: string, config: PledgeConfig): PledgeResponse {
  const sameOriginPath = (v: string | undefined): string | null => {
    if (!v) return null;
    try {
      const u = new URL(v, origin);
      if (u.origin !== origin) return null;
      if (u.pathname === ACTION_ENDPOINT) return null;
      return u.pathname + u.search;
    } catch {
      return null;
    }
  };
  const dest = sameOriginPath(target) ?? sameOriginPath(headers['referer']) ?? '/';
  // Only the path can traverse; URL parsing above already normalised it. A
  // `..` in the query (e.g. `?next=../x`) is data, so validate the path alone
  // and carry the (URL-serialised, CTL-free) query over unchanged.
  const q = dest.indexOf('?');
  const r = redirectResponse(q === -1 ? dest : dest.slice(0, q), 303, config, origin);
  const headersOut: Record<string, string> = { ...r.headers, 'Cache-Control': 'no-store' };
  if (q !== -1 && headersOut.Location) headersOut.Location += dest.slice(q);
  return { ...r, headers: headersOut };
}

/** Strips CR/LF and other control chars from a response header value. */
export function sanitizeHeaderValue(value: string): string {
  // eslint-disable-next-line no-control-regex -- intentional: control chars in header values enable response splitting.
  return value.replace(/[\x00-\x08\x0a-\x1f\x7f]/g, '');
}

/**
 * What kind of answer the client can use. Browsers opening a page say
 * `text/html`; programs say JSON, or ask an `/api/` address.
 */
function wantedFormat(req: { url: URL; headers: Record<string, string | undefined> }): 'html' | 'json' | 'text' {
  const accept = String(req.headers['accept'] ?? req.headers['Accept'] ?? '');
  if (accept.includes('text/html')) return 'html';
  if (accept.includes('application/json') || req.url.pathname.startsWith('/api/')) return 'json';
  return 'text';
}

/** A refusal: a readable page for someone in a browser, JSON for everyone else. */
function refusal(req: { url: URL; headers: Record<string, string | undefined> }, status: number, headers: Record<string, string>, json: Record<string, unknown>, message: string): PledgeResponse {
  if (wantedFormat(req) !== 'html') {
    return { status, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(json) };
  }
  return {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
    body: renderErrorPage(false, status, CLIENT_ERROR_TITLES[status] ?? 'Request Error', message),
  };
}

function waitMessage(retryAfterMs: number): string {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  if (seconds < 60) return `Please try again in ${seconds} second${seconds === 1 ? '' : 's'}.`;
  const minutes = Math.ceil(seconds / 60);
  return `Please try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

type AnyModule = PageModule | LayoutModule | RouteHandlerModule | MiddlewareModule | LoadingModule | ErrorModule | NotFoundModule | HeadModule;

/**
 * The request shape each runtime adapter hands to the handler.
 * `remoteAddress` is the socket peer (Node only — edge runtimes don't
 * expose it); `_pledgeReq` is stashed by innerHandler so the outer wrapper
 * can merge cookies()/headers() mutations into the response.
 */
interface TransportRequest {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: string | Buffer | null;
  remoteAddress?: string;
  /** Aborted when the client disconnects before the answer is complete. */
  signal?: AbortSignal;
  _pledgeReq?: PledgeRequest;
}

interface HandlerContext {
  config: PledgeConfig;
  routes: ReturnType<typeof resolveRoutes>;
  router: ReturnType<typeof createRouter>;
  tree: RouteTree | null;
  modules: Map<string, AnyModule>;
  moduleLoader: ModuleLoader;
  middleware: MiddlewareModule | null;
  pluginRunner: PluginRunner;
  /** SRI integrity hashes for framework-emitted /__pledge__/* assets */
  assetIntegrity: Record<string, string>;
  /** Import map injected into dev HTML so bare specifiers in unbundled modules resolve */
  devImportMap?: string;
  /** CONTRACT-V3 per-page client assets (null before the pledgepack 0.5 build) */
  routeAssets?: RouteAssets | null;
}

export interface RequestHandlerOptions {
  config: PledgeConfig;
  isDev?: boolean;
  /** Bundler dev server port for module transforms (dev mode only) */
  pledgepackPort?: number;
  /** Optional bundler adapter — if provided, used for module transforms instead of legacy transformFile */
  adapter?: BundlerAdapter;
}

/**
 * Collects all file paths that need to be loaded for a set of routes,
 * including convention files (loading, error, not-found, head).
 */
function collectAllFilePaths(routes: ResolvedRoute[]): string[] {
  const paths = new Set<string>();
  for (const route of routes) {
    paths.add(route.filePath);
    if (route.loadingFilePath) paths.add(route.loadingFilePath);
    if (route.errorFilePath) paths.add(route.errorFilePath);
    if (route.notFoundFilePath) paths.add(route.notFoundFilePath);
    if (route.headFilePath) paths.add(route.headFilePath);
    if (route.templateFilePath) paths.add(route.templateFilePath);
    if (route.globalErrorFilePath) paths.add(route.globalErrorFilePath);
    if (route.opengraphImageFilePath) paths.add(route.opengraphImageFilePath);
    if (route.twitterImageFilePath) paths.add(route.twitterImageFilePath);
  }
  return [...paths];
}

/**
 * Creates a request handler that routes requests to the appropriate
 * page, API route, or static asset. Integrates module loading,
 * middleware execution, and RSC rendering.
 */
export function createRequestHandler(options: RequestHandlerOptions) {
  const { config, isDev = false, pledgepackPort, adapter } = options;
  // Decoy paths and form field (tripwire.ts); null when off.
  const tripwires = resolveTripwires(config);

  // SECURITY-100 C-29: a configured object-typed session store is shared
  // with the brute-force counter so lockout is enforced across instances
  // (Redis/KV prefixes `pledge:session:` vs `bf:` don't collide). String
  // store configs ('memory'/'redis') resolve lazily in auth's
  // createSessionManager — apps wanting shared counters there can call
  // setBruteForceStore() with their resolved store directly.
  const sessionStore = config.session?.store;
  if (sessionStore && typeof sessionStore === 'object' && 'get' in sessionStore) {
    setBruteForceStore(sessionStore);
  }

  let localCtx: HandlerContext | null = null;
  // ROADMAP-2 goal 144: violation reports, created on the first report.
  let cspReports: CspReportCollector | null = null;
  // Promise singleton to prevent concurrent double-initialization: two
  // simultaneous first-requests both seeing localCtx === null would each run
  // the full init (scanning app dir, loading all modules), doing duplicate
  // work and potentially causing inconsistent state.
  let initPromise: Promise<HandlerContext> | null = null;

  /** Default request timeout in ms (30s, configurable via env) */
  const REQUEST_TIMEOUT_MS = requestTimeoutMs();

  /**
   * Wraps a promise with a timeout. Returns the promise result or a 504 timeout response.
   * On timeout, aborts the `AbortController` so handlers performing expensive
   * work (DB calls, renders, fetches) can bail early via `signal.aborted`
   * instead of continuing to consume CPU/memory after the response is gone.
   */
  function withTimeout<T>(
    promise: (signal: AbortSignal) => Promise<T>,
    timeoutMs: number,
    client?: AbortSignal,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      if (client?.aborted) controller.abort(client.reason);
      else client?.addEventListener('abort', () => controller.abort(client.reason), { once: true });
      const timer = setTimeout(() => {
        controller.abort();
        reject(new TimeoutError(`Request timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      promise(controller.signal)
        .then((result) => {
          clearTimeout(timer);
          resolve(result);
        })
        .catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  class TimeoutError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'TimeoutError';
    }
  }

  async function ensureContext() {
    if (localCtx) return localCtx;
    // If initialization is already in progress, wait for it instead of
    // running a duplicate initialization (prevents race condition).
    if (initPromise) return initPromise;
    initPromise = doEnsureContext();
    try {
      return await initPromise;
    } finally {
      initPromise = null;
    }
  }

  async function doEnsureContext(): Promise<HandlerContext> {
    if (localCtx) return localCtx;

    // Initialize the renderer and resolve routes in parallel (the critical
    // path the first request pays for).
    const coldStartBegin = Date.now();
    const [, routes] = await Promise.all([
      initRenderer(config),
      scanAppDir(join(config.rootDir, config.appDir)).then((files) => resolveRoutes(files, config)),
    ]);
    const router = createRouter(routes, config);

    // Load all modules including convention files
    const moduleLoader = createModuleLoader(config, isDev, pledgepackPort, adapter);
    const allPaths = collectAllFilePaths(routes);
    const modules = new Map<string, AnyModule>();
    await Promise.all(
      allPaths.map(async (filePath) => {
        try {
          const mod = await moduleLoader.load(filePath);
          modules.set(filePath, mod as AnyModule);
        } catch (err) {
          console.error(`[pledgestack] Failed to load module ${filePath}:`, err);
        }
      }),
    );

    const middleware = await moduleLoader.loadMiddleware();
    const pluginRunner = new PluginRunner(config.plugins ?? []);

    // SRI hashes for the framework's virtual assets. Dynamic import so edge
    // bundles don't statically pull in node:fs via virtual-modules.ts.
    let assetIntegrity: Record<string, string> = {};
    try {
      const { computeAssetIntegrity, loadImageVersions, loadPledgeAssetManifest } = await import('./virtual-modules');
      // Install the build's asset manifest so renderers resolve
      // /__pledge__/client.js-style URLs to their content-hashed names.
      // Explicitly cleared in dev: the virtual module serves generated code
      // at the stable paths and a stale prod manifest must not leak in.
      setPledgeAssetManifest(isDev ? null : loadPledgeAssetManifest(config));
      setImageVersions(isDev ? null : loadImageVersions(config));
      assetIntegrity = await computeAssetIntegrity(config, isDev, pledgepackPort);
    } catch {
      // Hashing is best-effort — never block startup on it.
    }

    // CONTRACT-V3 route assets. A corrupt table fails closed: startup errors
    // rather than serving pages whose scripts have no integrity.
    let routeAssets: RouteAssets | null = null;
    if (!isDev) {
      try {
        const { loadRouteAssets } = await import('./route-assets-fs');
        routeAssets = loadRouteAssets(config);
      } catch (err) {
        if (err instanceof Error && /route-assets\.json/.test(err.message)) throw err;
      }
    }
    // CONTRACT-V3 §6 (goals 113/114): `pledge dev` on pledgepack's dev server
    // writes the dev route table; pages load the same generated entries as
    // in production, plus the dev tooling (Fast Refresh, overlay, HMR).
    let devTools: { fastRefresh: boolean } | undefined;
    if (isDev) {
      try {
        const { loadDevRouteAssets } = await import('./route-assets-fs');
        const dev = loadDevRouteAssets(config);
        if (dev) {
          routeAssets = devRouteAssetsAsRouteAssets(dev);
          devTools = { fastRefresh: dev.fastRefresh };
        }
      } catch (err) {
        console.warn(`[pledgestack] ignoring the dev route table: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Dev-only import map: transformed app modules and the generated
    // router/client scripts use bare specifiers the browser cannot resolve
    // without it. Same pattern as pledgepack's own dev shell.
    let devImportMap: string | undefined;
    if (isDev) {
      try {
        const { buildDevImportMap } = await import('./virtual-modules');
        devImportMap = buildDevImportMap(config, devTools);
      } catch {
        // Missing node_modules must never block startup.
      }
    }

    localCtx = {
      config,
      routes,
      router,
      tree: router.tree,
      modules,
      moduleLoader,
      middleware,
      pluginRunner,
      assetIntegrity,
      devImportMap,
      routeAssets,
    };

    // Report cold start metrics when enabled (e.g. PLEDGE_COLD_START_METRICS=1)
    if (process.env.PLEDGE_COLD_START_METRICS === '1') {
      console.log(`[pledgestack] cold start: renderer + routes initialized in ${Date.now() - coldStartBegin}ms`);
    }

    return localCtx;
  }

  /** The requests made by `probePublicPage`: they have no client to limit or challenge. */
  const probes = new WeakSet<object>();
  const publicPages = new Map<string, { until: number; answer: Promise<string | null> }>();

  /**
   * Asks for a page as a visitor who is not signed in, for the sitemap: the
   * page's address when it answers 200 and may be listed, else null. A page
   * is asked again after ten minutes in production.
   */
  /** Asks this server for a page as a visitor without cookies would. */
  async function askAsVisitor(pathname: string, origin: string) {
    const url = new URL(origin);
    url.pathname = pathname;
    const probe: TransportRequest = { url, method: 'GET', headers: {} };
    probes.add(probe);
    const hook = egressScopeHook();
    const run = () => withTimeout((signal) => innerHandler(probe, signal), REQUEST_TIMEOUT_MS);
    const res = await (hook ? hook.run(run) : run());
    const header = (name: string) => res.headers[Object.keys(res.headers).find((k) => k.toLowerCase() === name) ?? ''];
    const listed = (html: string) => res.status === 200 && !/\b(?:noindex|none)\b/i.test(header('x-robots-tag') ?? '') && !isNoindex(html);
    return { res, header, listed };
  }

  /** The HTML of a public page, or null when it is not one. */
  async function publicPageHtml(path: string, origin: string): Promise<string | null> {
    const { res, header, listed } = await askAsVisitor(path, origin);
    if (res.status !== 200 || !/^text\/html\b/i.test(header('content-type') ?? '') || res.body === null) return null;
    const html = typeof res.body === 'string' ? res.body : await new Response(res.body as BodyInit).text();
    return listed(html) ? html : null;
  }

  function probePublicPage(path: string, origin: string): Promise<string | null> {
    const known = publicPages.get(path);
    if (known && known.until > Date.now()) return known.answer;
    const ask = async (pathname: string, redirects: number): Promise<string | null> => {
      const { res, header, listed } = await askAsVisitor(pathname, origin);
      // With locales in the path, `/about` answers with its default one.
      const location = header('location');
      if (config.i18n && redirects === 0 && res.status >= 300 && res.status < 400 && location?.startsWith('/') && !location.startsWith('//')) {
        return ask(location.split('?')[0], 1);
      }
      const head = await documentHead(res.body);
      return listed(head) ? pathname : null;
    };
    const answer = ask(path, 0).catch(() => null);
    if (!isDev) publicPages.set(path, { until: Date.now() + 10 * 60_000, answer });
    return answer;
  }

  async function innerHandler(req: TransportRequest, signal?: AbortSignal): Promise<PledgeResponse> {
    stripInternalRequestHeaders(req.headers);

    const context = await ensureContext();
    const { router, middleware } = context;

    // Per-request CSP nonce — stamped on every executable <script> the
    // framework emits and mirrored into the CSP header by the runtime
    // adapter. RenderSecurity.assetIntegrity carries build-stable SRI hashes.
    const cspNonce = generateCspNonce();
    const security: RenderSecurity = {
      cspNonce,
      assetIntegrity: context.assetIntegrity,
      strict: config.security === 'strict',
    };
    /** Stamps nonce/integrity on a buffered HTML response body. */
    const secureHtml = (html: string) => applyScriptSecurity(html, security);

    // Tripwires: a decoy path is recorded, then handled like any unknown page
    // (the prober sees the usual not-found page); a blocked client gets it for everything.
    if (tripwires) {
      const rawId = clientIdentifier(req.headers, config, req.remoteAddress);
      if (tripwires.isBlocked(rawId)) return await renderNotFoundResponse(context, req, security, cspNonce);
      if (tripwires.isDecoy(req.url.pathname, !!router.match(req.url.pathname))) {
        tripwires.trip({ kind: 'path', method: req.method, path: req.url.pathname.slice(0, 200), clientIdentifier: ipForLog(rawId, config) ?? '' }, rawId);
      }
    }

    // Build PledgeRequest for server utilities (cookies, headers, params).
    // Stashed on the transport req so the outer handler can merge cookies()
    // and headers() mutations into the response after innerHandler returns.
    const pledgeReq: PledgeRequest = {
      url: req.url,
      method: req.method,
      headers: { ...req.headers },
      params: {},
      // deepSanitize strips __proto__/constructor/prototype keys so a query
      // like ?__proto__[x]=1 can't pollute downstream object merges.
      // The raw query string rides along under a non-enumerable symbol, so a
      // typed page (definePage) decodes repeated keys (?tag=a&tag=b) through
      // its schema; the record itself keeps one value per key as before.
      query: withRawSearch(deepSanitize(Object.fromEntries(req.url.searchParams.entries())), req.url.search),
      cookies: parseCookies(req.headers),
      signal,
      // Resolved through trustedProxies — route code should use this rather
      // than trusting raw forwarded headers.
      ip: clientIdentifier(req.headers, config, req.remoteAddress),
    };
    // ROADMAP goal 40: the same inputs as Untrusted values (lazy getters, so
    // params assigned after routing are seen) — read via validate(schema, …).
    pledgeReq.input = requestInput(pledgeReq);
    (pledgeReq as RequestState)._rawInput = rawInputPolicy;
    req._pledgeReq = pledgeReq;

    // Set request context so server utilities can access it
    setRequestContext(pledgeReq);

    // Generate request ID for tracing — sanitize client-supplied value to
    // prevent log injection via newlines or control characters.
    const rawRequestId = req.headers['x-request-id'];
    const sanitizedRequestId = rawRequestId && /^[a-zA-Z0-9_-]{1,128}$/.test(rawRequestId)
      ? rawRequestId
      : randomUUID();
    pledgeReq.headers['x-request-id'] = sanitizedRequestId;

    /**
     * Runs the app middleware. Returns a response when middleware short-circuits
     * the request, or null to continue. For server-action POSTs the matcher is
     * also tested against the page that issued the action (Referer/Origin)
     * because the action endpoint itself never matches page-scoped matchers such
     * as "/dashboard/:path*" — without this, auth middleware would not protect
     * the actions invoked from the pages it guards. Rewrites are ignored for
     * actions.
     */
    const applyMiddleware = async (isAction: boolean): Promise<PledgeResponse | null> => {
      if (!middleware) return null;
      let shouldRun = true;
      if (middleware.matcher) {
        const matches = createMatcher(middleware.matcher, config.i18n);
        shouldRun = matches(req.url.pathname);
        if (!shouldRun && isAction) {
          // Fail closed: skip only when a same-origin referring page is
          // provably outside the matcher. A missing/unparseable/cross-origin
          // referer cannot prove that, so the middleware runs. (Referer is a
          // client-supplied hint — actions that need authorization must still
          // authenticate themselves; this only stops the common bypass.)
          shouldRun = true;
          const referer = req.headers['referer'];
          if (referer) {
            try {
              const refUrl = new URL(referer);
              if (refUrl.origin === req.url.origin) {
                shouldRun = matches(refUrl.pathname);
              }
            } catch {
              // Unparseable referer — keep running the middleware.
            }
          }
        }
      }
      if (!shouldRun) return null;

      // Include the body so middleware that inspects a POST/PUT/PATCH body
      // sees it (constructing a Request with a body is invalid for GET/HEAD).
      const canHaveBody = req.method !== 'GET' && req.method !== 'HEAD';
      const mwRequest = new Request(req.url, {
        method: req.method,
        headers: req.headers as HeadersInit,
        // Buffer is a valid body at runtime though the DOM lib types omit it.
        ...(canHaveBody && req.body != null ? { body: req.body as unknown as BodyInit } : {}),
      });
      const mwResult: MiddlewareResult = await middleware.default(mwRequest);

      if (mwResult.redirect) {
        // Validate redirect destination to prevent open-redirect attacks
        const safeDestination = validateRedirect(mwResult.redirect.destination, {
          origin: req.url.origin,
          allowedHosts: config.allowedRedirects,
        });
        if (!safeDestination) {
          return { status: 400, headers: {}, body: 'Invalid redirect' };
        }
        const chosen = mwResult.redirect.status;
        return {
          status: chosen !== undefined && [301, 302, 303, 307, 308].includes(chosen) ? chosen : mwResult.redirect.permanent ? 308 : 307,
          headers: { ...responseHeadersOf(mwResult), Location: safeDestination },
          body: null,
        };
      }

      if (mwResult.rewrite && !isAction) {
        // Validate that the rewrite stays same-origin to prevent open
        // redirect via an absolute URL in the middleware rewrite target.
        const rewriteUrl = new URL(mwResult.rewrite, req.url.origin);
        if (rewriteUrl.origin !== req.url.origin) {
          return { status: 400, headers: {}, body: 'Invalid rewrite: cross-origin not allowed' };
        }
        req.url = rewriteUrl;
      }

      if (mwResult.next === false) {
        return {
          status: 200,
          headers: { ...mwResult.headers, ...responseHeadersOf(mwResult) },
          body: '',
        };
      }

      // Merge middleware headers into the request
      if (mwResult.headers) {
        req.headers = { ...req.headers, ...mwResult.headers };
        pledgeReq.headers = { ...pledgeReq.headers, ...mwResult.headers };
        setRequestContext(pledgeReq);
      }
      if (mwResult.responseHeaders) {
        // The route's own win.
        const state = pledgeReq as RequestState;
        state._middlewareHeaders = responseHeadersOf(mwResult);
        state._responseHeaders = { ...state._responseHeaders, ...state._middlewareHeaders };
      }
      return null;
    };

    // Start tracing span for this request
    let tracingSpan: { end: (error?: Error) => void } | null = null;
    try {
      const { startSpan, isTracingEnabled, remoteParentSpan } = await import('./tracing');
      if (isTracingEnabled()) {
        // ROADMAP-2 goal 183: continue an incoming W3C trace; otherwise a new
        // trace (never a span left active by unrelated work).
        const traceparent = req.headers['traceparent'];
        const span = startSpan(`HTTP ${req.method} ${req.url.pathname}`, {
          'http.method': req.method,
          'http.url': req.url.toString(),
          'http.request_id': sanitizedRequestId,
        }, remoteParentSpan(typeof traceparent === 'string' ? traceparent : null));
        tracingSpan = span;
      }
    } catch {
      // Tracing module not available
    }

    try {
      // Method gate: TRACE/TRACK/CONNECT have no route semantics and are
      // classic XST/debug vectors — reject before any routing work.
      if (req.method === 'TRACE' || req.method === 'TRACK' || req.method === 'CONNECT') {
        return {
          status: 405,
          headers: { Allow: 'GET, HEAD, POST, PUT, DELETE, PATCH, OPTIONS', 'Content-Type': 'text/plain' },
          body: 'Method Not Allowed',
        };
      }

      // Built-in CSP violation report collector. Browser-sent reports arrive
      // as cross-origin POSTs without an Origin header and may carry cookies,
      // so this must run BEFORE the CSRF check — the endpoint is read-only
      // (logs and discards), so there is nothing to forge.
      if (req.url.pathname === '/__pledge__/csp-report' && req.method === 'POST') {
        // Unauthenticated public endpoint — bound it or attacker input
        // becomes unbounded log volume. 60/min per client is generous for
        // real violations (a broken page emits a handful per load) while
        // keeping a flood out of the console.
        const { checkRateLimit } = await import('pledgestack-core');
        const reportIp = clientIdentifier(req.headers, config, req.remoteAddress);
        // Its own bucket: on the bare client key, a page emitting violation
        // reports spent that visitor's request budget and got them 429s.
        if (!checkRateLimit(`csp-report:${reportIp}`, 60, 1).allowed) {
          return { status: 204, headers: {}, body: null };
        }
        const rawReport = typeof req.body === 'string'
          ? req.body
          : Buffer.isBuffer(req.body) ? req.body.toString('utf-8') : '';
        // ROADMAP-2 goal 144: normalized (no query strings), aggregated and
        // summarized for `pledge doctor`. Malformed reports are discarded.
        const violations = parseCspReports(rawReport.slice(0, 64 * 1024));
        if (violations.length) {
          cspReports ??= new CspReportCollector({ file: cspReportFile(config.rootDir, config.outDir) });
          cspReports.record(violations);
          for (const v of violations) console.warn('[pledgestack/csp-report]', JSON.stringify(v));
        }
        return { status: 204, headers: {}, body: null };
      }

      // The action endpoint only speaks POST — lock the method early so
      // GET/PUT/DELETE probes never reach the pipeline (goal B-18). An
      // OPTIONS preflight gets a short-circuit 204 advertising POST only.
      if (req.url.pathname === ACTION_ENDPOINT && req.method !== 'POST') {
        if (req.method === 'OPTIONS') {
          return {
            status: 204,
            headers: { 'Access-Control-Allow-Methods': 'POST', Allow: 'POST' },
            body: null,
          };
        }
        return {
          status: 405,
          headers: { 'Content-Type': 'application/json', Allow: 'POST' },
          body: JSON.stringify({ message: 'Method Not Allowed — actions accept POST only' }),
        };
      }

      // Handle server action endpoint
      if (req.url.pathname === ACTION_ENDPOINT && req.method === 'POST') {
        // Middleware (auth, redirects, headers) must guard actions too.
        {
          const mwResponse = await applyMiddleware(true);
          if (mwResponse) return mwResponse;
        }

        // Content-type allowlist: action calls are JSON RPC, plus plain HTML
        // form posts (ROADMAP goal 63: forms work without JavaScript). Form
        // posts carry the action id in a field and must pass a double-submit
        // CSRF token check on top of the origin check below.
        const actionContentType = (req.headers['content-type'] ?? '').toLowerCase();
        // Compare the media type itself (before any `;` parameters): a
        // substring test let `text/plain;a=application/json` — a "simple"
        // content type browsers send cross-site with no preflight — pass as JSON.
        const actionMediaType = actionContentType.split(';', 1)[0]!.trim();
        const isFormPost = actionMediaType === 'application/x-www-form-urlencoded'
          || actionMediaType === 'multipart/form-data';
        if (actionMediaType !== 'application/json' && !isFormPost) {
          return {
            status: 415,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Unsupported Media Type — expected application/json or a form post' }),
          };
        }

        let formData: FormData | null = null;
        if (isFormPost) {
          const parsedForm = await parseActionForm(req.body, req.headers['content-type'] ?? '');
          if ('status' in parsedForm) return parsedForm;
          formData = parsedForm.form;
        }
        const formField = (name: string): string | undefined => {
          const v = formData?.get(name);
          return typeof v === 'string' ? v : undefined;
        };

        const actionId = isFormPost ? formField(FORM_ACTION_FIELD) : req.headers['x-pledge-action-id'];
        if (!actionId) {
          return { status: 400, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'Missing action ID' }) };
        }

        // Action-endpoint token: when a deployment secret is configured,
        // HTML responses carry a `pledge_at` cookie (v2: session-bound +
        // timestamped HMAC — see issueActionToken). A client that never
        // loaded a page — scanners hammering the RPC endpoint directly —
        // gets 403, and a token exfiltrated from one session cannot be
        // replayed under a different session jar. Deliberately skipped when
        // no secret exists so dev workflows are unaffected.
        if (hasConfiguredSecret() && !verifyActionToken(pledgeReq.cookies[actionTokenCookieName(req)], pledgeReq.cookies)) {
          return {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Missing or invalid action token' }),
          };
        }

        // Server actions are state-changing and cookie-authenticated, so they
        // must pass the same CSRF check as any other mutating request — and
        // it must run BEFORE the action-id allowlist below, so a cross-site
        // caller can't enumerate valid ids through 404-vs-403 probes.
        // CSRF is decoupled from securityHeaders — disabling headers should
        // not silently disable CSRF protection.
        if (config.csrf !== false && !passesCsrf(req.headers, trustedOrigins(req.url.origin, config, isDev), pledgeReq.cookies)) {
          return {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'CSRF check failed' }),
          };
        }
        // No-JS form posts: double-submit token (cookie == hidden field),
        // required even without cookies — a plain cross-site form must never
        // trigger an action.
        if (isFormPost && config.csrf !== false
          && !validateCsrfToken(readCsrfCookie(pledgeReq.cookies, pledgeReq.url), formField(FORM_CSRF_FIELD))) {
          return formErrorResponse(403, 'Invalid or missing CSRF token. Reload the page and submit the form again.');
        }
        // The decoy field is hidden from people: whatever filled it is a bot.
        // It is answered as a success would be (303), and the action does not run.
        if (isFormPost && tripwires?.formField && formField(FORM_DECOY_FIELD)) {
          const rawId = clientIdentifier(req.headers, config, req.remoteAddress);
          tripwires.trip({ kind: 'form-field', method: 'POST', path: ACTION_ENDPOINT, clientIdentifier: ipForLog(rawId, config) ?? '' }, rawId);
          const back = formField(FORM_REDIRECT_FIELD);
          const location = back && back.startsWith('/') && !back.startsWith('//') && !back.includes('\\') && !/[\r\n]/.test(back) ? back : '/';
          return { status: 303, headers: { Location: location, 'Cache-Control': 'no-store' }, body: '' };
        }

        if (config.rateLimit !== false) {
          const { checkRateLimit } = await import('pledgestack-core');
          const rl = typeof config.rateLimit === 'object' ? config.rateLimit : {};
          const maxTokens = rl.maxTokens ?? 100;
          const clientId = clientIdentifier(req.headers, config, req.remoteAddress);
          // Two buckets (goal B-19): a coarse per-client endpoint cap (4×) so
          // total volume stays bounded, plus a per-action sub-bucket at the
          // configured limit so one hot action can't starve the rest.
          // A configured shared store (Redis…) replaces the per-process bucket (goal 77).
          const hit = (key: string, max: number, refill: number) =>
            rl.store ? rl.store.hit(key, max, refill) : checkRateLimit(key, max, refill);
          const globalResult = await hit(`action:${clientId}`, maxTokens * 4, rl.refillRate ?? 2);
          // The per-action bucket is keyed by the action id, which is client
          // input: only a registered id gets one, so random ids can't mint
          // a fresh bucket per request (unknown ids answer 404 below).
          const knownAction = hasServerFn(actionId) || getServerAction(actionId) !== undefined;
          const perActionResult = globalResult.allowed && knownAction
            ? await hit(`action:${clientId}:${actionId}`, maxTokens, rl.refillRate ?? 2)
            : globalResult;
          if (!perActionResult.allowed) {
            return {
              status: 429,
              headers: {
                'Content-Type': 'application/json',
                ...rateLimitHeaders(maxTokens, perActionResult),
              },
              body: JSON.stringify({ error: 'Too Many Requests', retryAfterMs: perActionResult.retryAfterMs }),
            };
          }
        }

        // Action-id allowlist BEFORE body parse (goal B-14): the id must be
        // a registered server function or legacy action — unknown ids get a
        // uniform 404 (no id echo, no "found vs threw" oracle past CSRF).
        const isServerFn = hasServerFn(actionId);
        const actionFn = isServerFn ? undefined : getServerAction(actionId);
        if (!isServerFn && !actionFn) {
          emitActionAudit(config, {
            actionId,
            kind: 'unknown',
            clientIdentifier: clientIdentifier(req.headers, config, req.remoteAddress),
            ok: false,
            status: 404,
            durationMs: 0,
          });
          return { status: 404, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'Unknown action' }) };
        }

        // Parse body (may arrive as a Buffer from the Node server, or a string
        // from edge runtimes). Byte/arg/depth caps run before deepSanitize so
        // a hostile payload can't exhaust the recursion budget (goal B-13).
        const rawBody = typeof req.body === 'string'
          ? req.body
          : Buffer.isBuffer(req.body) ? req.body.toString('utf-8') : '';
        if (rawBody.length > MAX_ACTION_BODY_BYTES) {
          return {
            status: 413,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Action body too large' }),
          };
        }
        let args: unknown[];
        const formRedirectTarget = formField(FORM_REDIRECT_FIELD);
        if (formData) {
          // The action receives the submitted FormData (framework fields removed).
          for (const k of [FORM_ACTION_FIELD, FORM_REDIRECT_FIELD, FORM_CSRF_FIELD, FORM_DECOY_FIELD]) formData.delete(k);
          args = [formData];
        } else try {
          const parsed = JSON.parse(rawBody || '{}') as { args?: unknown[] };
          if (!Array.isArray(parsed.args)) {
            args = [];
          } else if (parsed.args.length > MAX_ACTION_ARGS || jsonDepth(parsed.args) > MAX_ACTION_ARG_DEPTH) {
            return {
              status: 400,
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ message: 'Action arguments exceed size/depth limits' }),
            };
          } else {
            // Strip __proto__/constructor/prototype keys so action args can't
            // pollute objects they get merged into downstream.
            args = deepSanitize(parsed.args);
          }
        } catch {
          return { status: 400, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'Invalid JSON body' }) };
        }

        const clientId = clientIdentifier(req.headers, config, req.remoteAddress);
        const dispatchStart = Date.now();

        // Try server functions first (new TanStack Start-style API).
        // Server functions use the same action endpoint and ID header but
        // are registered via createServerFn() rather than serverAction().
        if (isServerFn) {
          try {
            const result = await dispatchServerFn(actionId, args, {
              method: req.method,
              url: req.url.toString(),
              headers: req.headers,
            });
            emitActionAudit(config, {
              actionId, kind: 'server-fn', clientIdentifier: clientId,
              ok: true, status: 200, durationMs: Date.now() - dispatchStart,
            });
            if (isFormPost) return formRedirect(formRedirectTarget, req.headers, req.url.origin, config);
            return {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
              // Sanitize the result the same way as inputs — a returned
              // own-property `__proto__` key would serialize fine and could
              // pollute client-side merges (goal B-17).
              body: JSON.stringify({ result: deepSanitize(result) }),
            };
          } catch (err) {
            const answered = actionControlFlowResponse(err, pledgeReq, isFormPost, req.url.origin, config, isDev);
            if (answered) {
              emitActionAudit(config, {
                actionId, kind: 'server-fn', clientIdentifier: clientId,
                ok: answered.status < 400, status: answered.status, durationMs: Date.now() - dispatchStart,
              });
              return answered.response;
            }
            logRequestError('Server function error', err, req, config);
            const isProd = !showErrorDetails(isDev);
            emitActionAudit(config, {
              actionId, kind: 'server-fn', clientIdentifier: clientId,
              ok: false, status: 500, durationMs: Date.now() - dispatchStart,
            });
            if (isFormPost) return formErrorResponse(500, 'The form could not be submitted. Please try again.');
            return {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ message: isProd ? 'Server function failed' : (err instanceof Error ? err.message : 'Server function failed') }),
            };
          }
        }

        try {
          const result = await actionFn!(...args);
          emitActionAudit(config, {
            actionId, kind: 'action', clientIdentifier: clientId,
            ok: true, status: 200, durationMs: Date.now() - dispatchStart,
          });
          // Post/Redirect/Get: a no-JS submission lands on a GET page, so a
          // reload never re-submits.
          if (isFormPost) return formRedirect(formRedirectTarget, req.headers, req.url.origin, config);
          return {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ result: deepSanitize(result) }),
          };
        } catch (err) {
          const answered = actionControlFlowResponse(err, pledgeReq, isFormPost, req.url.origin, config, isDev);
          if (answered) {
            emitActionAudit(config, {
              actionId, kind: 'action', clientIdentifier: clientId,
              ok: answered.status < 400, status: answered.status, durationMs: Date.now() - dispatchStart,
            });
            return answered.response;
          }
          logRequestError('Server action error', err, req, config);
          // In production, don't leak internal error details to the client.
          const isProd = !showErrorDetails(isDev);
          emitActionAudit(config, {
            actionId, kind: 'action', clientIdentifier: clientId,
            ok: false, status: 500, durationMs: Date.now() - dispatchStart,
          });
          if (isFormPost) return formErrorResponse(500, 'The form could not be submitted. Please try again.');
          return {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              message: isProd ? 'Action failed' : (err instanceof Error ? err.message : 'Action failed'),
              // Dev only (goal 118): location and code frame for the overlay.
              ...(isDev ? { devError: devErrorPayload(err, config.rootDir) } : {}),
            }),
          };
        }
      }

      // Execute middleware first (respecting matcher config if present)
      {
        const mwResponse = await applyMiddleware(false);
        if (mwResponse) return mwResponse;
      }

      // Auto-apply bot detection (if enabled in config)
      if (config.botDetection && !probes.has(req)) {
        const { detectBot } = await import('./safety-net');
        const botResult = detectBot({
          headers: req.headers,
          method: req.method,
          path: req.url.pathname,
        });
        if (botResult.isBot && botResult.shouldChallenge) {
          return {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Bot detected', challenge: true }),
          };
        }
      }

      // Auto-apply rate limiting (if enabled in config). `methods` scopes
      // the limit to those HTTP methods — mutation-only limiting avoids
      // throttling page views while still covering state-changing routes.
      const rateLimitCfg = typeof config.rateLimit === 'object' ? config.rateLimit : {};
      const rateLimitApplies =
        config.rateLimit &&
        !probes.has(req) &&
        (!rateLimitCfg.methods ||
          rateLimitCfg.methods.some((m) => m.toUpperCase() === req.method));
      if (rateLimitApplies) {
        const { checkRateLimit } = await import('pledgestack-core');
        const rateLimitConfig = rateLimitCfg;
        const maxTokens = rateLimitConfig.maxTokens ?? 100;
        const refillRate = rateLimitConfig.refillRate ?? 10;
        const ip = clientIdentifier(req.headers, config, req.remoteAddress);
        const rateResult = rateLimitConfig.store
          ? await rateLimitConfig.store.hit(ip, maxTokens, refillRate)
          : checkRateLimit(ip, maxTokens, refillRate);
        if (!rateResult.allowed) {
          return refusal(req, 429, rateLimitHeaders(maxTokens, rateResult), { error: 'Too Many Requests', retryAfterMs: rateResult.retryAfterMs }, waitMessage(rateResult.retryAfterMs));
        }
      }

      // Auto-apply brute force protection on auth endpoints (default: on —
      // path-scoped so it costs nothing for apps without auth routes, and the
      // check is a no-op until recordFailedAttempt() starts tracking).
      // Covers login plus the other credential-bearing endpoints — signup,
      // password reset, OTP/email verification — which are equally
      // flood-worthy. Extend via config.authPaths. Exact match or path
      // prefix only, to avoid false positives like /blog/login-tips.
      if (config.bruteForceProtection !== false && isAuthPath(req.url.pathname, config)) {
        const { checkBruteForce } = await import('./safety-net');
        const ip = clientIdentifier(req.headers, config, req.remoteAddress);
        // A guess holds one of the attempts the client has left until its answer
        // is known: fifty sent at once are not all tried before the first counts.
        const bfResult: BruteForceCheckResult & { leave?: () => void } = req.method === 'POST'
          ? await signInGate.enter(ip, () => checkBruteForce(ip), signal)
          : await checkBruteForce(ip);
        if (bfResult.leave) signInSlots.set(req, bfResult.leave);
        if (bfResult.lockedOut) {
          const retryAfterMs = Math.max(0, (bfResult.lockoutEndsAt ?? Date.now()) - Date.now());
          return refusal(req, 429, rateLimitHeaders(0, { remaining: 0, retryAfterMs }), { error: 'Too many login attempts. Try again later.' }, `Too many failed attempts. ${waitMessage(retryAfterMs)}`);
        }
      }

      // `export const csrf = false` in the route.ts this path leads to.
      const takesCrossSiteWrites = (pathname: string): boolean => {
        const path = (config.i18n && extractLocale(canonicalPath(pathname), config.i18n)?.pathWithoutLocale) || pathname;
        const route = router.match(path)?.route;
        return route?.mode === 'api' && (context.modules.get(route.filePath) as RouteHandlerModule | undefined)?.csrf === false;
      };

      // CSRF protection for state-changing requests (server actions are handled
      // by the same check in their own branch above). CSRF is decoupled from
      // securityHeaders — disabling headers should not silently disable CSRF.
      const isStateChanging = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method);
      const isServerAction = req.url.pathname === ACTION_ENDPOINT;
      if (isStateChanging && !isServerAction && config.csrf !== false) {
        if (!passesCsrf(req.headers, trustedOrigins(req.url.origin, config, isDev), pledgeReq.cookies, config.cors?.origins)
          && !takesCrossSiteWrites(req.url.pathname)) {
          return refusal(req, 403, {}, { error: 'CSRF check failed: origin mismatch' }, 'This form was sent from another site or an old page. Go back, reload the page and send it again.');
        }
      }

      // Serve robots.txt and sitemap.xml automatically
      const seoResponse = await tryServeSeoRoute(req.url.pathname, context.config, context.tree, {
        isDev,
        modules: context.modules,
        probe: (path) => probePublicPage(path, req.url.origin),
        page: (path) => publicPageHtml(path, req.url.origin),
        loadModule: (name) => loadAppModule(context.moduleLoader, config, name, isDev),
      });
      if (seoResponse) {
        return seoResponse;
      }

      // Old addresses (`redirects` in the config).
      const moved = redirectRules.length > 0 ? findRedirect(req.url.pathname, redirectRules) : null;
      if (moved) {
        return { status: moved.status, headers: { Location: withSearch(moved.to, req.url.search) }, body: null };
      }

      // Serve OG/Twitter images from opengraph-image.tsx / twitter-image.tsx
      const ogResponse = await tryServeOgImage(req.url.pathname, context.config, context.routes, context.moduleLoader);
      if (ogResponse) {
        return ogResponse;
      }

      // i18n: extract locale from pathname if configured
      let matchPathname = req.url.pathname;
      let requestLocale: string | undefined;
      if (config.i18n) {
        const extracted = extractLocale(canonicalPath(req.url.pathname), config.i18n);
        if (extracted) {
          matchPathname = extracted.pathWithoutLocale;
          requestLocale = extracted.locale;
        } else if (!(req.url.pathname.startsWith('/api/') && router.match(req.url.pathname)?.route.mode === 'api')) {
          // An API route answers without a locale: a webhook sender or a
          // script does not follow redirects.
          // No locale prefix and 'always' strategy — redirect to detected locale
          const acceptLang = req.headers['accept-language'] ?? '';
          const { detectLocale, addLocalePrefix } = await import('pledgestack-core');
          const preferred = detectLocale(acceptLang, config.i18n);
          // Keep the query string — dropping it lost e.g. `?page=2` or a
          // signed token on the first visit without a locale prefix.
          const redirectUrl = addLocalePrefix(req.url.pathname, preferred, config.i18n) + req.url.search;
          return {
            status: 307,
            // The chosen destination varies on Accept-Language — a shared
            // cache must not serve one locale's redirect to another client.
            headers: { Location: redirectUrl, Vary: 'Accept-Language' },
            body: null,
          };
        }
      }

      const match = router.match(matchPathname);
      if (match && (req.method === 'GET' || req.method === 'HEAD')) {
        const location = otherSlashForm(req.url.pathname, config.trailingSlash ?? false, match.route.mode === 'api');
        if (location) return { status: 308, headers: { Location: location + req.url.search }, body: null };
      }
      if (!match) {
        // Try to render not-found page
        return await renderNotFoundResponse(context, req, security, cspNonce);
      }

      egressScopeHook()?.enter(match.route.filePath);
      (req as DocumentRequest)._pledgeRouteFile = match.route.filePath;

      // Update params in request context
      pledgeReq.params = match.params;
      (pledgeReq as RequestState)._routeFile = routeName(match.route.filePath);
      setRequestContext(pledgeReq);

      // Run routeMatch plugin hooks (e.g. the rate-limiter plugin). A plugin
      // may short-circuit the request by setting `response`. These hooks were
      // previously never invoked by the pipeline, so plugins like
      // rateLimitMiddleware had no effect at all.
      const routeMatchResult = await context.pluginRunner.runRouteMatch({
        config,
        pathname: matchPathname,
        method: req.method,
        params: match.params,
        headers: req.headers,
        ip: clientIdentifier(req.headers, config, req.remoteAddress),
      });
      if (routeMatchResult?.response) {
        return {
          status: routeMatchResult.response.status,
          headers: { 'Content-Type': 'application/json' },
          body: routeMatchResult.response.body,
        };
      }

      // API route
      if (match.route.mode === 'api') {
        const mod = context.modules.get(match.route.filePath) as RouteHandlerModule | undefined;
        if (!mod) {
          return { status: 500, headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: renderErrorPage(isDev, 500, 'Internal Server Error', 'Route module not loaded') };
        }

        // CORS preflight handling for API routes
        const corsConfig: CorsConfig = config.cors ?? DEFAULT_CORS_CONFIG;
        const corsResult = corsMiddleware(req.method, req.headers, corsConfig);
        // Only a real preflight (OPTIONS + Access-Control-Request-Method) gets
        // the CORS answer; a plain OPTIONS reaches the route's own export.
        if (corsResult && isPreflightRequest(req.method, req.headers)) {
          // Preflight request. A disallowed origin is rejected with 403 rather
          // than answered with a 204 success.
          if (corsResult.rejected) {
            return {
              status: 403,
              headers: { 'Content-Type': 'text/plain' },
              body: 'CORS origin not allowed',
            };
          }
          return {
            status: 204,
            headers: corsResult.headers,
            body: null,
          };
        }

        const httpMethods = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];
        // Only real HTTP-method exports are dispatchable — a request method
        // such as "constructor" must never resolve to an arbitrary property.
        const exported = Object.keys(mod).filter((k) => httpMethods.includes(k) && typeof mod[k as keyof RouteHandlerModule] === 'function');
        // HEAD falls back to GET (RFC 9110 9.3.2); the body is dropped below.
        const dispatchMethod = req.method === 'HEAD' && !exported.includes('HEAD') && exported.includes('GET') ? 'GET' : req.method;
        const handlerFn = (httpMethods.includes(dispatchMethod) ? mod[dispatchMethod as keyof RouteHandlerModule] : undefined) as
          | ((req: Request) => Promise<Response> | Response)
          | undefined;
        if (!handlerFn) {
          const allowed = [...exported];
          if (allowed.includes('GET') && !allowed.includes('HEAD')) allowed.splice(allowed.indexOf('GET') + 1, 0, 'HEAD');
          if (!allowed.includes('OPTIONS')) allowed.push('OPTIONS');
          const allow = allowed.join(', ');
          if (req.method === 'OPTIONS') {
            // A plain OPTIONS with no route export: answer with the methods.
            return { status: 204, headers: { ...(corsResult?.headers ?? {}), Allow: allow }, body: null };
          }
          return { status: 405, headers: { Allow: allow }, body: 'Method Not Allowed' };
        }
        let response: Response;
        if ((handlerFn as unknown as Record<symbol, unknown>)[PLEDGE_API_ROUTE] === true) {
          // A defineApiRoute export takes the framework request (validated
          // input, trusted-proxy IP, route params) and returns a PledgeResponse.
          const parsed = await parseApiRouteBody(req.body, req.headers['content-type'] ?? '');
          if (!parsed) {
            return {
              status: 400,
              headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
              body: JSON.stringify({ error: 'Invalid request body' }),
            };
          }
          pledgeReq.body = parsed.value;
          const result = await (handlerFn as unknown as (r: PledgeRequest) => Promise<PledgeResponse> | PledgeResponse)(guardRequest(pledgeReq, rawInputPolicy, routeName(match.route.filePath)));
          response = pledgeToWebResponse(result);
        } else {
          const request = new Request(req.url, {
            method: req.method,
            headers: req.headers as HeadersInit,
            body: req.body == null ? undefined : (req.body as unknown as BodyInit),
            // Aborts at the request timeout and when the client disconnects.
            signal,
          });
          response = await handlerFn(request);
          // The documented PledgeResponse.json()/stream()/... helpers return
          // the PledgeResponse class, not a Web Response — convert it.
          const maybeClass = response as unknown as { toWebResponse?: unknown } | null;
          if (!(response instanceof Response) && maybeClass && typeof maybeClass.toWebResponse === 'function') {
            response = (maybeClass.toWebResponse as () => Response).call(maybeClass);
          }
          if (!(response instanceof Response)) {
            throw new TypeError(
              `${req.method} export of ${match.route.filePath} returned ${response === null ? 'null' : typeof response}, not a Response. ` +
                'Return a Web Response (e.g. Response.json(...)), or wrap the handler with defineApiRoute().',
            );
          }
        }

        // OG pipeline: rasterize ImageResponse bodies (X-Pledge-OG) that are
        // SVG-shaped; layout-based trees stay for PledgePack's build-time renderer.
        const ogRendered = await maybeRenderOgResponse(response);

        // Extract Set-Cookie separately: Headers.entries() combines multiple
        // Set-Cookie into one comma-joined value (corrupting cookies that
        // contain commas, e.g. Expires), so pull the real array via
        // getSetCookie() and drop the combined entry from the flat record.
        const setCookies = typeof ogRendered.headers.getSetCookie === 'function'
          ? ogRendered.headers.getSetCookie()
          : [];
        const responseHeaders = Object.fromEntries(ogRendered.headers.entries());
        delete responseHeaders['set-cookie'];
        if (corsResult) {
          Object.assign(responseHeaders, corsResult.headers);
          // The default CORP: same-origin would contradict an explicitly
          // allowed cross-origin CORS route — relax it for this response so
          // the two policies agree.
          if (corsResult.headers['Access-Control-Allow-Origin']) {
            responseHeaders['Cross-Origin-Resource-Policy'] = 'cross-origin';
          }
        }

        // HTML from a route handler is buffered so the transport can hash
        // its inline scripts into the CSP (a stream would force the
        // 'unsafe-inline' fallback — found by the browser suite, goal 93).
        const routeContentType = ogRendered.headers.get('content-type') ?? '';
        if (req.method === 'HEAD' && ogRendered.body) {
          // HEAD carries headers only — release the (possibly streaming) body.
          try { await ogRendered.body.cancel(); } catch { /* already closed */ }
        }
        const routeBody = req.method === 'HEAD'
          ? null
          : routeContentType.includes('text/html') && ogRendered.body
            ? await ogRendered.text()
            : ogRendered.body;
        return {
          status: ogRendered.status,
          headers: responseHeaders,
          body: routeBody,
          ...(setCookies.length > 0 ? { cookies: setCookies } : {}),
        };
      }

      // Pages are render endpoints — only GET/HEAD produce documents. A
      // mutating method that reached here already passed CSRF but has no
      // handler to receive it; 405 is more honest than rendering a page.
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return {
          status: 405,
          headers: { Allow: 'GET, HEAD', 'Content-Type': 'text/plain' },
          body: 'Method Not Allowed',
        };
      }

      (req as PageRequest)._pledgePage = true;

      // A page whose module did not load has nothing to render. It used to
      // answer 200 with the file's path on the server.
      if (!isDev && !context.modules.has(match.route.filePath)) {
        console.error(`[pledgestack] ${match.route.filePath} did not load when the server started (see the error above), so ${match.route.pattern} answers 500.`);
        return await serverErrorResponse(req, 'Something went wrong while rendering this page.', '');
      }

      // SSR or RSC page
      try {
        // The page's own schemas, before any render, layout or cache: what they
        // refuse is answered here and is never shown to the page.
        const checked = checkPageInput(context.modules.get(match.route.filePath), match.params, pledgeReq.query, routeName(match.route.filePath));
        if (!checked.ok) {
          if (isDev) console.warn(`[pledgestack] ${routeName(match.route.filePath)}: \`input.${checked.part}\` refused the request, so it answers ${checked.status}.`, checked.issues ?? '');
          throw Object.assign(new Error(`The page's \`input.${checked.part}\` schema refused this address.`), { name: 'HttpError', status: checked.status });
        }
        match.input = checked.input;

        // Static export mode — always use SSR (no streaming)
        if (config.output === 'export') {
          const renderCtx: PluginRenderContext = {
            config,
            url: req.url,
            pathname: req.url.pathname,
            params: match.params,
            status: 200,
            headers: {},
          };
          await context.pluginRunner.runRenderStart(renderCtx);
          let html = await renderSSR({
            config,
            match,
            tree: context.tree!,
            modules: context.modules as Map<string, PageModule | LayoutModule | LoadingModule | ErrorModule | NotFoundModule | HeadModule>,
            searchParams: pledgeReq.query,
            security,
          });
          html = await context.pluginRunner.runRenderEnd(renderCtx, html);
          html = await context.pluginRunner.runTransformHtml(html, renderCtx);
          return {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
            body: secureHtml(html),
            cspNonce,
          };
        }

        // 'pledge' renders via the React adapter, so it is RSC-capable too.
        if (config.rsc && ['react', 'pledge'].includes(config.framework ?? 'react') && match.route.mode !== 'ssg') {
          const html = await renderRSCToHTML({
            config,
            match,
            tree: context.tree!,
            modules: context.modules as Map<string, PageModule | LayoutModule>,
            searchParams: pledgeReq.query,
            security,
          });
          return {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
            body: secureHtml(html),
            cspNonce,
          };
        }

        // PPR: serve prerendered static shell + stream dynamic holes
        if (config.ppr && match.route.mode !== 'ssg' && !(match.route as { mode?: string }).mode?.includes('api')) {
          try {
            const { renderDynamicHoles } = await import('pledgestack-core');
            const { existsSync, readFileSync } = await import('node:fs');
            const { join: joinPath } = await import('node:path');

            // Try to load the prerendered static shell from the build output.
            // Same naming helper as the build-time writer (static-export):
            // params-specific shell first (generateStaticParams routes), then
            // the route-level shell.
            const { pprShellFileName } = await import('pledgestack-core');
            const shellDir = joinPath(config.rootDir, config.outDir, 'ppr-shells');
            let staticShell: string | undefined;
            for (const fileName of [
              pprShellFileName(match.route.pattern, match.params as Record<string, string>),
              pprShellFileName(match.route.pattern),
            ]) {
              const shellPath = joinPath(shellDir, fileName);
              if (existsSync(shellPath)) {
                staticShell = readFileSync(shellPath, 'utf-8');
                break;
              }
            }

            // At request time, render dynamic holes into the prerendered shell
            // If we have a cached shell, the dynamic holes fill in the placeholders
            // If not, we render the full page (fallback to SSR-like behavior)
            const stream = await renderDynamicHoles({
              config,
              match,
              tree: context.tree!,
              modules: context.modules as Map<string, PageModule | LayoutModule | LoadingModule | ErrorModule | NotFoundModule | HeadModule | TemplateModule>,
              staticShell,
              searchParams: pledgeReq.query,
              isPrerender: false,
              security,
            });
            return {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8', 'Transfer-Encoding': 'chunked' },
              body: stream,
              cspNonce,
            };
          } catch (pprErr) {
            // redirect()/notFound()/HTTP errors are answers: the outer catch
            // turns them into a response. Rendering again would only repeat them.
            if (isControlFlowError(pprErr)) throw pprErr;
            console.warn('[pledgestack] PPR render failed, falling back to SSR:', pprErr);
          }
        }

        // Use true streaming (ReadableStream) when loading.tsx is present.
        // HTML-renderer pages render once, below: that adapter buffers its
        // "streams", so these paths would only render a failing page again.
        const htmlPages = isHtmlRenderer();
        if (match.route.loadingFilePath && !htmlPages) {
          try {
            const stream = await renderRSCStream({
              config,
              match,
              tree: context.tree!,
              modules: context.modules as Map<string, PageModule | LayoutModule | LoadingModule | ErrorModule | NotFoundModule | HeadModule | TemplateModule>,
              searchParams: pledgeReq.query,
              security,
            });
            return {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8', 'Transfer-Encoding': 'chunked' },
              body: stream,
              cspNonce,
            };
          } catch (streamErr) {
            if (isControlFlowError(streamErr)) throw streamErr;
            console.warn('[pledgestack] RSC stream failed, falling back to buffered SSR:', streamErr);
          }
        }

        // Use buffered streaming SSR (renderToPipeableStream with Suspense)
        // when error boundaries or loading boundaries exist but RSCStream failed
        if ((match.route.loadingFilePath || match.route.errorFilePath) && !htmlPages) {
          try {
            const html = await renderSSRStream({
              config,
              match,
              tree: context.tree!,
              modules: context.modules as Map<string, PageModule | LayoutModule | LoadingModule | ErrorModule | NotFoundModule | HeadModule | TemplateModule>,
              searchParams: pledgeReq.query,
              security,
            });
            return {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
              body: secureHtml(html),
              cspNonce,
            };
          } catch (ssrStreamErr) {
            if (isControlFlowError(ssrStreamErr)) throw ssrStreamErr;
            console.warn('[pledgestack] SSR stream failed, falling back to non-streaming:', ssrStreamErr);
          }
        }

        // ISR: when the page exports a positive `revalidate` (seconds) and no
        // query params vary the output, serve from the ISR cache with
        // stale-while-revalidate. Only in production (dev always renders fresh).
        const pageMod = context.modules.get(match.route.filePath) as (PageModule & { revalidate?: number }) | undefined;
        const revalidate = getRevalidateSeconds(pageMod);
        // Include locale in the ISR cache key so different locales sharing the
        // same pathname don't get each other's cached HTML (#28).
        const isrPath = canonicalPath(req.url.pathname);
        const isrKey = requestLocale ? `${requestLocale}::${isrPath}` : isrPath;
        const isrEligible = !isDev
          && revalidate > 0
          && Object.keys(pledgeReq.query).length === 0
          && Object.keys(match.params).length === 0;

        const doRenderSSR = () => renderSSR({
          config,
          match,
          tree: context.tree!,
          modules: context.modules as Map<string, PageModule | LayoutModule | LoadingModule | ErrorModule | NotFoundModule | HeadModule>,
          searchParams: pledgeReq.query,
          // ISR HTML is shared across visitors: no per-request nonce in it.
          ...(isrEligible ? {} : { security }),
        });

        let html: string;
        if (isrEligible) {
          const cached = getIsr(isrKey);
          if (cached) {
            // Serve cached immediately; regenerate in the background if stale.
            // The regeneration renders as an anonymous visitor (no cookies or
            // headers), never as the visitor whose request triggered it.
            if (cached.stale && !isRevalidating(isrKey)) {
              markRevalidating(isrKey, true);
              const anonymous: PledgeRequest = { ...pledgeReq, cookies: {}, headers: {}, input: undefined };
              for (const k of ['_usedRequestData', '_responseCookies', '_responseHeaders', '_afterCallbacks', '_scoped'] as const) {
                delete (anonymous as unknown as Record<string, unknown>)[k];
              }
              void runWithRequestContext(anonymous, doRenderSSR)
                .then((fresh) => {
                  if (usedRequestData(anonymous)) invalidateIsr(isrKey);
                  else setIsr(isrKey, fresh, revalidate);
                })
                .catch((e) => console.error('[pledgestack] ISR revalidation failed:', e))
                .finally(() => markRevalidating(isrKey, false));
            }
            html = cached.html;
          } else {
            // Many visitors asking for a page that is not cached yet get one
            // render, not one each. Null means the render cannot be shared.
            // (No await when nothing runs: it would let the others in here too.)
            const running = isrRenders.get(isrKey);
            const shared = running ? await running : null;
            if (shared !== null) html = shared;
            else {
              const render = doRenderSSR();
              const sharable = render.then((out) => (usedRequestData(pledgeReq) ? null : out), () => null);
              if (!isrRenders.has(isrKey)) {
                isrRenders.set(isrKey, sharable);
                void sharable.finally(() => { if (isrRenders.get(isrKey) === sharable) isrRenders.delete(isrKey); });
              }
              html = await render;
              // A render that read cookies, headers or other per-visitor input
              // is personal: caching it would serve this visitor's page to
              // everyone until it expires.
              if (usedRequestData(pledgeReq)) warnPersonalIsr(match.route.filePath);
              else setIsr(isrKey, html, revalidate);
            }
          }
        } else {
          html = await doRenderSSR();
        }

        let finalHtml = html;

        // CONTRACT-V3 §5: swap the generic client tag for this page's own
        // entries (modulepreload + module scripts with SRI), or drop every
        // framework script on a zero-JS page.
        if (context.routeAssets) {
          const pageAssets = pageAssetsFor(context.routeAssets, config.rootDir, match.route.filePath);
          if (pageAssets)
            finalHtml = injectRouteAssets(finalHtml, pageAssets, {
              nonce: isrEligible ? undefined : cspNonce,
              importMap: context.routeAssets.import_map ?? undefined,
            });
        }

        // Stamp CSP nonce + SRI on emitted scripts. ISR-cached HTML is shared
        // across requests, so it gets SRI only — a frozen nonce could never
        // match the next request's CSP nonce.
        finalHtml = applyScriptSecurity(
          finalHtml,
          isrEligible ? { assetIntegrity: security.assetIntegrity, strict: security.strict } : security,
        );

        // Cache policy: ISR pages may be held by shared caches for the
        // revalidate window (opted in via `revalidate`); every other dynamic
        // response is no-store so a CDN/proxy can't persist personalized HTML.
        const cacheControl = isrEligible
          ? `public, s-maxage=${revalidate}, stale-while-revalidate`
          : 'no-store';

        // ETag / 304 only for ISR HTML: it is the same bytes for everyone.
        // Every other render carries a fresh CSP nonce, so its ETag could
        // never match and only cost a hash of the whole page.
        if (isrEligible) {
          const etag = generateETag(finalHtml);
          if (isETagMatch(req.headers['if-none-match'] ?? req.headers['If-None-Match'], etag)) {
            return {
              status: 304,
              headers: { ETag: etag, 'Cache-Control': cacheControl },
              body: null,
            };
          }
          return {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: etag, 'X-Request-Id': sanitizedRequestId, 'Cache-Control': cacheControl },
            body: finalHtml,
          };
        }

        return {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Request-Id': sanitizedRequestId, 'Cache-Control': cacheControl },
          body: finalHtml,
          cspNonce,
        };
      } catch (err) {
        // redirect()/notFound() throw sentinel errors that land here after
        // bubbling out of the render tree — convert them into real responses
        // instead of reporting them as render failures.
        const pending = pledgeReq as PledgeRequest & { _redirectDestination?: string; _redirectStatus?: number; _notFoundCalled?: boolean };
        if (pending._redirectDestination) {
          return redirectResponse(pending._redirectDestination, pending._redirectStatus ?? 307, config, req.url.origin);
        }
        if (pending._notFoundCalled) {
          return await renderNotFoundResponse(context, req, security, cspNonce);
        }
        // A page that refuses the request with an HTTP error (`pledgestack/kit`'s
        // `permissions.assert()` → ForbiddenError, `requireContext()` →
        // UnauthorizedError, `new HttpError(404, …)`, or anything with the
        // HttpError shape) answers with that 4xx, not a 500. An unrelated error
        // that merely carries a `status` (an upstream fetch) stays a 500. The
        // message is shown, escaped, in dev only (production gets a generic line:
        // messages may carry internal detail).
        const httpStatus = clientErrorStatus(err) ?? httpErrorStatus(err);
        if (httpStatus === 404) return await renderNotFoundResponse(context, req, security, cspNonce);
        if (httpStatus !== null) {
          (req as DocumentRequest)._pledgeOwnDocument = true;
          return {
            status: httpStatus,
            headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
            body: renderErrorPage(isDev, httpStatus, CLIENT_ERROR_TITLES[httpStatus] ?? 'Request Error', showErrorDetails(isDev) ? (err as Error).message : clientErrorText(httpStatus), '', undefined, homeCanHelp(httpStatus, req.url.pathname, config)),
          };
        }
        logRequestError('Render error', err, req, config);
        // In dev, a page whose module failed to load reports the load error
        // (e.g. a syntax error in a component it imports), not "not found".
        return await serverErrorResponse(req, 'Something went wrong while rendering this page.', isDev ? devErrorScriptTag(devErrorPayload(context.moduleLoader.loadError?.(match.route.filePath) ?? err, config.rootDir)) : '');
      }
    } finally {
      clearRequestContext();
      if (tracingSpan) tracingSpan.end();
    }
  }

  async function renderNotFoundResponse(context: HandlerContext, req: TransportRequest, security: RenderSecurity, cspNonce: string): Promise<PledgeResponse> {
    const pathname = req.url.pathname;
    // A program asked: it gets JSON, not the site's page.
    if (wantedFormat(req) === 'json') {
      return { status: 404, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error: 'Not Found' }) };
    }
    (req as DocumentRequest)._pledgeOwnDocument = true;
    // The nearest one that renders: when a layout calls notFound(), the page
    // inside that layout cannot be shown, and the one above it is.
    for (const route of notFoundOwners(context.routes, pathname)) {
      const file = route.notFoundFilePath!;
      if (!context.modules.get(file)) continue;
      try {
        const html = await renderNotFound({
          config: context.config,
          match: { pathname, params: {}, route },
          tree: context.tree!,
          modules: context.modules as Map<string, PageModule | LayoutModule | LoadingModule | ErrorModule | NotFoundModule | HeadModule>,
        });
        return {
          status: 404,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
          body: applyScriptSecurity(withDocumentAssets(html, file, cspNonce, (req as DocumentRequest)._pledgeRouteFile), security),
          cspNonce,
        };
      } catch (err) {
        if (!isControlFlowError(err)) console.error('[pledgestack] Not-found render error:', err);
      }
    }

    if (wantedFormat(req) === 'html') {
      return {
        status: 404,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
        body: renderErrorPage(false, 404, 'Page Not Found', 'There is nothing at this address.'),
      };
    }
    return {
      status: 404,
      headers: { 'Content-Type': 'text/plain' },
      body: 'Not Found',
    };
  }

  /**
   * The stylesheets of a not-found or global-error page: those of its own file
   * and the layouts around it. After notFound() in a page (`routeFile`), that
   * page's scripts keep the islands of the layouts alive.
   */
  function withDocumentAssets(html: string, file: string, nonce: string, routeFile?: string): string {
    const table = localCtx?.routeAssets;
    if (!table) return html;
    const own = pageAssetsFor(table, config.rootDir, file);
    const page = routeFile ? pageAssetsFor(table, config.rootDir, routeFile) : null;
    // A page that hydrates whole has the CSS of everything around it in one file.
    if (page) return injectRouteAssets(html, own && !own.dev && page.hydration !== 'full' ? { ...page, styles: own.styles } : page, { nonce });
    return own && !own.dev ? injectRouteAssets(html, own, { nonce }) : html;
  }

  /**
   * The 500 page: the app's `global-error.tsx` when it has one, else the
   * built-in page. Both show the request's reference, which the server log
   * carries too, so a visitor's report can be matched to its error.
   */
  async function serverErrorResponse(req: TransportRequest, message: string, devExtra: string): Promise<PledgeResponse> {
    (req as DocumentRequest)._pledgeOwnDocument = true;
    const reference = req._pledgeReq?.headers['x-request-id'];
    const own = !isDev ? localCtx?.routes.find((r) => r.globalErrorFilePath)?.globalErrorFilePath : undefined;
    const mod = own ? (localCtx?.modules.get(own) as { default?: unknown } | undefined) : undefined;
    if (typeof mod?.default === 'function') {
      try {
        const { renderGlobalError } = await import('pledgestack-core');
        const cspNonce = generateCspNonce();
        const digest = reference ?? '';
        const html = await renderGlobalError(mod.default, { error: Object.assign(new Error('Something went wrong.'), { digest, stack: undefined }), digest, reset: () => {} });
        return { status: 500, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body: applyScriptSecurity(withDocumentAssets(html, own!, cspNonce), { cspNonce, assetIntegrity: localCtx?.assetIntegrity ?? {} }), cspNonce };
      } catch (renderErr) {
        console.error('[pledgestack] global-error.tsx failed to render, using the built-in page:', renderErr);
      }
    }
    
    return {
      status: 500,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
      body: renderErrorPage(isDev, 500, 'Internal Server Error', message, devExtra, reference),
    };
  }

  /** What app code gets when it reads request input no schema has checked. */
  const rawInputPolicy: RawInputPolicy | undefined = config.security === 'strict' ? 'refuse' : isDev ? 'warn' : undefined;
  const routeName = (file: string) => relative(config.rootDir, file).split('\\').join('/');

  const redirectRules = compileRedirects(config.redirects ?? []);
  const signInGate = new SignInGate();
  /** What a sign-in attempt being answered gives back when it is done. */
  const signInSlots = new WeakMap<TransportRequest, () => void>();

  /** ISR pages being rendered for the first time: others wait instead of rendering the same page again. */
  const isrRenders = new Map<string, Promise<string | null>>();

  /**
   * Feeds the built-in brute-force guard: a 401 from a credential-bearing
   * endpoint (login, signup, password reset, OTP — see isAuthPath) counts as a
   * failed attempt for the client, so checkBruteForce() (enforced above on the
   * next request) actually has data to lock out on. Without this, apps had to
   * remember to call recordFailedAttempt() themselves. Successes deliberately
   * do NOT clear the counter here — an attacker with their own valid account
   * could otherwise reset it between guesses.
   */
  async function trackFailedAuth(req: TransportRequest, response: PledgeResponse): Promise<void> {
    if (
      response.status !== 401 ||
      req.method !== 'POST' ||
      config.bruteForceProtection === false ||
      !isAuthPath(req.url.pathname, config)
    ) {
      return;
    }
    try {
      const { recordFailedAttempt } = await import('./safety-net');
      await recordFailedAttempt(clientIdentifier(req.headers, config, req.remoteAddress));
    } catch (err) {
      console.error('[pledgestack] Failed to record failed auth attempt:', err);
    }
  }

  /**
   * CONTRACT-V3 §5 for every HTML page response, whichever render path
   * produced it (buffered, RSC, streamed, PPR): the page's own entries, or
   * no script at all on a zero-JS page.
   */
  function withRouteAssets(response: PledgeResponse, req: TransportRequest): PledgeResponse {
    const { _pledgeRouteFile: file, _pledgeOwnDocument: own } = req as DocumentRequest;
    if (own) return response; // not the page: it has its own styles, or needs none
    const assets = localCtx?.routeAssets;
    if (!file || !assets || response.status === 304) return response;
    const type = String(response.headers?.['Content-Type'] ?? response.headers?.['content-type'] ?? '');
    if (!type.startsWith('text/html')) return response;
    const page = pageAssetsFor(assets, config.rootDir, file);
    if (!page) return response;
    const o = response.cspNonce ? { nonce: response.cspNonce, importMap: assets.import_map ?? undefined } : { importMap: assets.import_map ?? undefined };
    if (typeof response.body === 'string') return { ...response, body: injectRouteAssets(response.body, page, o) };
    if (response.body instanceof ReadableStream) return { ...response, body: injectRouteAssetsStream(response.body, page, o) };
    return response;
  }

  // Runtime access evidence (dev, or PLEDGE_ACCESS_EVIDENCE=1 in tests).
  const evidence = accessEvidenceEnabled(isDev) ? createAccessEvidenceRecorder(config.rootDir) : null;

  /**
   * A masked 403 must be the very answer an unknown address gets: its own
   * text ("CSRF check failed", "Forbidden"), a header the route had set or
   * the route's stylesheets told what the 404 hides.
   */
  async function maskedResponse(req: TransportRequest): Promise<PledgeResponse> {
    const context = await ensureContext();
    const cspNonce = generateCspNonce();
    delete (req as DocumentRequest)._pledgeRouteFile;
    const state = req._pledgeReq as RequestState | undefined;
    if (state) {
      state._responseHeaders = state._middlewareHeaders;
      delete state._responseCookies;
      state.params = {};
    }
    const render = () => renderNotFoundResponse(context, req, { cspNonce, assetIntegrity: context.assetIntegrity, strict: config.security === 'strict' }, cspNonce);
    // In the request's context: a not-found page may read cookies.
    return finalizeResponse(state ? await runWithRequestContext(state, render) : await render(), req, config, context.devImportMap);
  }

  async function handler(req: TransportRequest): Promise<PledgeResponse> {
    try {
      // Also a thrown refusal (`throw new UnauthorizedError()`) counts as a failure.
      const response = await answer(req);
      await trackFailedAuth(req, response);
      return response;
    } finally {
      signInSlots.get(req)?.();
    }
  }

  async function answer(req: TransportRequest): Promise<PledgeResponse> {
    try {
      // ROADMAP-2 goal 146: each request runs in its own egress scope,
      // narrowed to the matched route once routing is done.
      const egressHook = egressScopeHook();
      const response = egressHook
        ? await egressHook.run(() => withTimeout((signal) => innerHandler(req, signal), REQUEST_TIMEOUT_MS, req.signal))
        : await withTimeout((signal) => innerHandler(req, signal), REQUEST_TIMEOUT_MS, req.signal);
      if (evidence) {
        const routeFile = (req as DocumentRequest)._pledgeRouteFile;
        const checks = req._pledgeReq ? ((req._pledgeReq as { _scoped?: Map<string, unknown> })._scoped?.get(ACCESS_CHECKS_SLOT) as AccessCheck[] | undefined) : undefined;
        if (routeFile) evidence.record(routeFile, req.method, response.status, checks ?? []);
      }
      if (config.maskForbidden === true && response.status === 403) return await maskedResponse(req);
      return finalizeResponse(withRouteAssets(response, req), req, config, localCtx?.devImportMap);
    } catch (err) {
      // The client left and the work stopped because of it: not a failure of the app.
      if (req.signal?.aborted && !(err instanceof TimeoutError)) {
        return finalizeResponse({ status: 499, headers: { 'Content-Type': 'text/plain' }, body: null }, req, config);
      }
      // redirect() thrown outside the render tree (route handlers, middleware,
      // module init) lands here — honor it like an in-render redirect.
      const pending = req._pledgeReq as (PledgeRequest & { _redirectDestination?: string; _redirectStatus?: number; _notFoundCalled?: boolean }) | undefined;
      if (pending?._redirectDestination) {
        return finalizeResponse(
          redirectResponse(pending._redirectDestination, pending._redirectStatus ?? 307, config, req.url.origin),
          req,
          config,
        );
      }
      if (pending?._notFoundCalled) {
        try {
          const context = await ensureContext();
          const cspNonce = generateCspNonce();
          const resp = await renderNotFoundResponse(
            context,
            req,
            { cspNonce, assetIntegrity: context.assetIntegrity, strict: config.security === 'strict' },
            cspNonce,
          );
          return finalizeResponse(resp, req, config, context.devImportMap);
        } catch {
          // fall through to the generic 500
        }
      }
      if (err instanceof TimeoutError) {
        console.error(`[pledgestack] ${err.message} — ${req.method} ${req.url.pathname}`);
        return finalizeResponse({
          status: 504,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
          body: renderErrorPage(isDev, 504, 'Gateway Timeout', 'The request took too long to process.'),
        }, req, config, localCtx?.devImportMap);
      }
      // A route handler or middleware that refuses the request with an HTTP
      // error (`new HttpError(403, …)`, kit's ForbiddenError…) answers with
      // that 4xx, like a page does — not a 500.
      const httpStatus = clientErrorStatus(err) ?? httpErrorStatus(err);
      if (httpStatus !== null) {
        if (config.maskForbidden === true && httpStatus === 403) return await maskedResponse(req);
        return finalizeResponse(httpErrorResponse(err as Error, httpStatus, req, isDev, config), req, config, localCtx?.devImportMap);
      }
      logRequestError('Unhandled request error', err, req, config);
      // ROADMAP-2 goal 118: in dev the page carries the error (message,
      // file:line:column, code frame) for the overlay. Never in production.
      const devError = isDev ? devErrorScriptTag(devErrorPayload(err, config.rootDir)) : '';
      if (wantedFormat(req) === 'json') {
        const reference = req._pledgeReq?.headers['x-request-id'];
        return finalizeResponse({
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({ error: showErrorDetails(isDev) && err instanceof Error ? err.message : 'Internal Server Error', ...(reference ? { requestId: reference } : {}) }),
        }, req, config);
      }
      return finalizeResponse(await serverErrorResponse(req, 'Something went wrong on the server.', devError), req, config, localCtx?.devImportMap);
    }
  }

  function invalidate(onlyFile?: string) {
    if (localCtx) {
      if (onlyFile) {
        // Goal 119: invalidate just one server entry, keeping other routes cached.
        localCtx.moduleLoader.invalidate(onlyFile);
      } else {
        localCtx.moduleLoader.invalidateAll();
        localCtx = null;
      }
    }
  }

  /**
   * Resolves a WebSocket route from the app directory: `app/ws/<name>/route.ts`
   * whose default export is a ws route handler (`defineWebSocketRoute`,
   * `createAuthenticatedWSRoute`, kit's `live.route`). The Node server calls
   * this on upgrade for `/ws/*` paths, so dev and start serve the same files.
   */
  async function resolveWsRoute(pathname: string): Promise<WsRouteHandler | undefined> {
    const context = await ensureContext();
    const match = context.router.match(pathname);
    if (!match || match.route.mode !== 'api') return undefined;
    const mod = context.modules.get(match.route.filePath) as { default?: unknown } | undefined;
    return isWsRouteHandler(mod?.default) ? mod.default : undefined;
  }

  /**
   * Whether the app itself answers `pathname`: a route, a redirect from the
   * config or the JSON feed. `pledge dev` asks before it takes an address
   * with a file extension for a file (`/files/x.png`, `/api/openapi.json`).
   */
  async function answersPath(pathname: string): Promise<boolean> {
    if (redirectRules.length > 0 && findRedirect(pathname, redirectRules)) return true;
    const context = await ensureContext();
    if (pathname === '/feed.json') return true;
    if (context.router.match(pathname)) return true;
    if (!config.i18n) return false;
    const extracted = extractLocale(canonicalPath(pathname), config.i18n);
    return extracted ? context.router.match(extracted.pathWithoutLocale) !== null : false;
  }

  /**
   * The HTTP-side checks a WebSocket upgrade must pass before the socket is
   * accepted. Upgrades never reach `handler`, so without this they skipped
   * the rate limiter and the app's middleware (an auth middleware guarding
   * `/ws/*` did nothing). Returns the refusal, or null to accept.
   */
  async function checkWsUpgrade(req: { url: URL; headers: Record<string, string>; remoteAddress?: string }): Promise<{ status: number; text: string } | null> {
    stripInternalRequestHeaders(req.headers);
    const clientId = clientIdentifier(req.headers, config, req.remoteAddress);

    if (config.rateLimit) {
      const { checkRateLimit } = await import('pledgestack-core');
      const rl = typeof config.rateLimit === 'object' ? config.rateLimit : {};
      const maxTokens = rl.maxTokens ?? 100;
      const refillRate = rl.refillRate ?? 10;
      const key = `ws:${clientId}`;
      const result = rl.store ? await rl.store.hit(key, maxTokens, refillRate) : checkRateLimit(key, maxTokens, refillRate);
      if (!result.allowed) return { status: 429, text: 'Too Many Requests' };
    }

    const { middleware } = await ensureContext();
    if (!middleware) return null;
    if (middleware.matcher && !createMatcher(middleware.matcher, config.i18n)(req.url.pathname)) return null;
    const pledgeReq: PledgeRequest = {
      url: req.url,
      method: 'GET',
      headers: { ...req.headers },
      params: {},
      query: withRawSearch(deepSanitize(Object.fromEntries(req.url.searchParams.entries())), req.url.search),
      cookies: parseCookies(req.headers),
      ip: clientId,
    };
    pledgeReq.input = requestInput(pledgeReq);
    (pledgeReq as RequestState)._rawInput = rawInputPolicy;
    let result: MiddlewareResult;
    try {
      result = await runWithRequestContext(pledgeReq, () => middleware.default(new Request(req.url, { method: 'GET', headers: req.headers as HeadersInit })));
    } catch (err) {
      console.error('[pledgestack] middleware failed on a WebSocket upgrade:', err);
      return { status: 500, text: 'Internal Server Error' };
    }
    // A socket cannot follow a redirect or be rewritten: an auth middleware
    // sending the visitor to /login means the upgrade is not allowed.
    if (result.redirect || result.rewrite || result.next === false) return { status: 403, text: 'Forbidden' };
    return null;
  }

  /** The matched route pattern for metrics labels, or `unmatched`: never the raw path. */
  async function routeLabel(pathname: string): Promise<string> {
    try {
      const match = (await ensureContext()).router.match(pathname);
      return match ? match.route.pattern : 'unmatched';
    } catch {
      return 'unmatched';
    }
  }

  return { handler, invalidate, resolveWsRoute, checkWsUpgrade, routeLabel, answersPath };
}

/** A ws route handler is an object with at least one of the socket callbacks. */
function isWsRouteHandler(value: unknown): value is WsRouteHandler {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return ['onOpen', 'onMessage', 'onClose', 'onError'].some((k) => typeof v[k] === 'function');
}

/**
 * Default cache policy: every response that flows through the request
 * handler is dynamic (static assets and framework virtual modules are
 * served before the handler runs), so anything without an explicit
 * Cache-Control gets no-store — a shared CDN/proxy cache must never store
 * personalized HTML, API payloads, redirects, or error pages. Routes opt
 * into caching explicitly: ISR via `revalidate` (sets s-maxage itself),
 * API/OG/SEO routes by sending their own Cache-Control.
 */
/**
 * Merges cookies() and headers() mutations made by route code during
 * handling into the final response. The mutable stores live on the request
 * context; without this, `cookies(c => c.set('session', …))` / `setSession()`
 * would write into a void and never reach the client. Route-set response
 * headers take precedence over utility-store entries.
 */
function mergeResponseState(resp: PledgeResponse, req: TransportRequest): PledgeResponse {
  const pledgeReq = req._pledgeReq as (PledgeRequest & {
    _responseHeaders?: Record<string, string>;
    _responseCookies?: Record<string, string>;
  }) | undefined;
  if (!pledgeReq) return resp;
  const extraHeaders = pledgeReq._responseHeaders;
  const extraCookies = pledgeReq._responseCookies;
  if (!extraHeaders && !extraCookies) return resp;
  return {
    ...resp,
    headers: { ...(extraHeaders ?? {}), ...resp.headers },
    ...(extraCookies && Object.keys(extraCookies).length > 0
      ? { cookies: [...(resp.cookies ?? []), ...Object.values(extraCookies)] }
      : {}),
  };
}

function ensureCacheControl(resp: PledgeResponse): PledgeResponse {
  const hasCacheControl = Object.keys(resp.headers).some((k) => k.toLowerCase() === 'cache-control');
  if (hasCacheControl) return resp;
  return { ...resp, headers: { ...resp.headers, 'Cache-Control': 'no-store' } };
}

/**
 * Terminal response pipeline — runs on every response before it reaches the
 * runtime adapter. Centralizing here means route code, middleware, and
 * cookies()/headers() mutations all pass the same egress checks:
 *
 *  1. mergeResponseState — fold in cookies()/headers() mutations
 *  2. header sanitization — strip CR/LF/CTLs that would split the response
 *  3. default Content-Type — a body without one invites sniffing
 *  4. Cache-Control: no-store — dynamic responses are never CDN-cacheable,
 *     except a page that is the same for everyone (see publicPagePolicy)
 *  5. maskForbidden — optional 403→404 to prevent resource enumeration
 *  6. action token — HTML responses carry the signed `pledge_at` cookie
 */
/**
 * Reserved framework-internal header namespaces (request side). Strip
 * inbound `x-pledge-*`/`x-middleware-*` before anything reads them — a
 * client spoofing one could masquerade as already-authenticated internal
 * traffic (the x-middleware-subrequest bypass class). `x-pledge-action-id`
 * is the one legitimate client→server member — its value is validated
 * against the action registry anyway. `x-pledge-csrf` grants nothing alone:
 * it only counts when it equals the request's own CSRF cookie.
 */
const ALLOWED_INTERNAL_REQUEST_HEADERS = new Set(['x-pledge-action-id', CSRF_HEADER]);

export function stripInternalRequestHeaders(headers: Record<string, string | string[] | undefined>): void {
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (lower.startsWith('x-middleware-') || (lower.startsWith('x-pledge-') && !ALLOWED_INTERNAL_REQUEST_HEADERS.has(lower))) {
      delete headers[key];
    }
  }
}

/**
 * The framework-internal response namespace: `x-pledge-*` markers (e.g. the
 * OG rasterization flags consumed by maybeRenderOgResponse) are wire-
 * invisible to clients — stripped here so they can't leak, and can't be
 * reflected back in as spoofed internals on the next request.
 */
export function stripInternalResponseHeaders(headers: Record<string, string>): Record<string, string> {
  const internalKeys = Object.keys(headers).filter((k) => k.toLowerCase().startsWith('x-pledge-'));
  if (internalKeys.length === 0) return headers;
  const out = { ...headers };
  for (const key of internalKeys) delete out[key];
  return out;
}

/** The matched route's file, and whether something else answers: a not-found, error or built-in page. */
type DocumentRequest = TransportRequest & { _pledgeRouteFile?: string; _pledgeOwnDocument?: boolean };

/** Set on a request once a page (not a route handler) renders for it. */
type PageRequest = TransportRequest & { _pledgePage?: boolean };

/**
 * The address `path` redirects to when it has the wrong trailing slash, or
 * null. The result always stays on this site: `//host/` is never sent on.
 */
export function otherSlashForm(path: string, trailingSlash: boolean | 'ignore', isRouteHandler = false): string | null {
  if (trailingSlash === 'ignore' || path === '/') return null;
  if (path.endsWith('/') === trailingSlash) return null;
  if (trailingSlash && (isRouteHandler || /\.[^/]*$/.test(path))) return null;
  const target = trailingSlash ? `${path}/` : path.replace(/\/+$/, '') || '/';
  return target.replace(/^[/\\]+/, '/');
}

/** The first part of a document, up to the end of its head. A stream is stopped there. */
async function documentHead(body: PledgeResponse['body']): Promise<string> {
  if (typeof body === 'string') return body.split('</head>', 1)[0];
  if (!(body instanceof ReadableStream)) return '';
  const reader = (body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let head = '';
  try {
    while (!head.includes('</head>') && head.length < 1_000_000) {
      const { done, value } = await reader.read();
      if (done) break;
      head += typeof value === 'string' ? value : decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return head;
}

/**
 * Whether a document can send anything back: it has a form or a script that
 * runs. Only then does it need the CSRF and action cookies. A stream cannot
 * be looked at, so it counts as one that can.
 */
export function canWriteBack(body: PledgeResponse['body']): boolean {
  if (typeof body !== 'string') return body != null;
  if (/<form\b/i.test(body)) return true;
  return (body.match(/<script\b[^>]*>/gi) ?? []).some((tag) => !/\btype=["']application\/(?:ld\+)?json["']/i.test(tag));
}

/** Shared caches may keep it, but ask on every request whether it still holds. */
const PUBLIC_PAGE_CACHE = 'public, max-age=0, must-revalidate';

/**
 * A page that is the same for everyone gets an ETag instead of `no-store`, so
 * browsers and CDNs can reuse it and Back is instant. Everything must agree:
 * no cookies or credentials came with the request, the render read nothing
 * about the visitor, no cookie is set, and the page has no form or script
 * (those carry per-request tokens and nonces). Anything else stays `no-store`.
 */
function publicPagePolicy(resp: PledgeResponse, req: TransportRequest): PledgeResponse {
  const cacheControl = Object.keys(resp.headers).find((k) => k.toLowerCase() === 'cache-control');
  if (cacheControl && resp.headers[cacheControl] !== 'no-store') return resp;
  if (!(req as PageRequest)._pledgePage || resp.status !== 200 || typeof resp.body !== 'string' || !req._pledgeReq) return resp;
  if (Object.keys(req.headers).some((k) => /^(?:cookie|authorization)$/i.test(k))) return resp;
  if (usedRequestData(req._pledgeReq) || (resp.cookies?.length ?? 0) > 0 || Object.keys(resp.headers).some((k) => k.toLowerCase() === 'set-cookie')) return resp;
  if (canWriteBack(resp.body) || (resp.cspNonce && resp.body.includes(resp.cspNonce))) return resp;
  const etag = generateETag(resp.body);
  const headers = { ...resp.headers, [cacheControl ?? 'Cache-Control']: PUBLIC_PAGE_CACHE, ETag: etag };
  if (isETagMatch(req.headers['if-none-match'] ?? req.headers['If-None-Match'], etag)) return { ...resp, status: 304, headers, body: null };
  return { ...resp, headers };
}

function finalizeResponse(resp: PledgeResponse, req: TransportRequest, config: PledgeConfig, devImportMap?: string): PledgeResponse {
  let out = mergeResponseState(resp, req);

  out = { ...out, headers: stripInternalResponseHeaders(out.headers) };

  // Dev import map: HTML responses get the <script type="importmap"> that lets
  // the browser resolve bare specifiers in unbundled transformed modules.
  // The tag carries this response's CSP nonce — script-src has no
  // 'unsafe-inline', and strict-dynamic trusts the module graph it unlocks.
  if (devImportMap) {
    out = { ...out, body: injectDevImportMap(out.body, devImportMap, out.cspNonce, out.headers) };
  }

  // 2. Sanitize header values — a user-influenced value containing CR/LF
  //    (e.g. a redirect target built from a query param) would otherwise
  //    reach the raw socket or crash the adapter's writeHead.
  let headersChanged = false;
  const sanitizedHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(out.headers)) {
    const clean = sanitizeHeaderValue(value);
    if (clean !== value) headersChanged = true;
    sanitizedHeaders[key] = clean;
  }
  if (headersChanged) out = { ...out, headers: sanitizedHeaders };

  // 3. Default Content-Type on bodies that don't declare one — nosniff
  //    limits the blast radius but an explicit type is the honest answer.
  const hasContentType = Object.keys(out.headers).some((k) => k.toLowerCase() === 'content-type');
  if (out.body != null && !hasContentType) {
    out = {
      ...out,
      headers: {
        ...out.headers,
        'Content-Type': typeof out.body === 'string' ? 'text/plain; charset=utf-8' : 'application/octet-stream',
      },
    };
  }

  // 4. Cache policy.
  const writesBack = canWriteBack(out.body);
  out = ensureCacheControl(publicPagePolicy(out, req));

  // 5. Optional enumeration masking — 403s leak that a resource exists but
  //    is forbidden; operators who prefer indistinguishable misses opt in.
  if (config.maskForbidden === true && out.status === 403) {
    out = { ...out, status: 404 };
  }

  // 6. Issue the action-endpoint token on HTML responses when a deployment
  //    secret is configured. The cookie rides along on same-site fetches;
  //    the action endpoint requires it (see innerHandler). v2 tokens are
  //    bound to the request's session cookie and self-expire.
  if (hasConfiguredSecret() && writesBack) {
    const contentType = out.headers['Content-Type'] ?? out.headers['content-type'] ?? '';
    if (contentType.includes('text/html')) {
      const secure = actionTokenSecure(req);
      const tokenName = actionTokenCookieName(req);
      // Bind to the principal cookies the browser will hold after THIS
      // response: a page that sets the session/CSRF cookie for the first
      // time (e.g. a no-JS form page, ROADMAP goal 63) must issue a token
      // that verifies on the next request.
      const bindCookies = withResponseCookies(req._pledgeReq?.cookies ?? {}, out.cookies ?? [], out.headers);
      const tokenCookie = `${tokenName}=${issueActionToken(bindCookies)}; HttpOnly; SameSite=Lax; Path=/${secure ? '; Secure' : ''}`;
      const existing = out.cookies ?? [];
      if (!existing.some((c) => c.startsWith(`${tokenName}=`))) {
        out = { ...out, cookies: [...existing, tokenCookie] };
        // D-38: a Set-Cookie response that an operator has made explicitly
        // cacheable must Vary on Cookie — otherwise a shared cache may serve
        // one user's token-issuing response to another.
        const varyKey = Object.keys(out.headers).find((k) => k.toLowerCase() === 'vary');
        const vary = varyKey ? out.headers[varyKey] : '';
        if (!vary.toLowerCase().split(',').map((s) => s.trim()).includes('cookie')) {
          out = { ...out, headers: { ...out.headers, [varyKey ?? 'Vary']: vary ? `${vary}, Cookie` : 'Cookie' } };
        }
      }
    }
  }

  // 6a. BREACH: a plain CSRF token written into a hand-made form (React
  //     pages; the HTML renderer and kit components mask their own) is
  //     masked here, so compressed pages never repeat its bytes.
  if (typeof out.body === 'string' && out.body.includes(`name="${FORM_CSRF_FIELD}"`)) {
    const contentType = out.headers['Content-Type'] ?? out.headers['content-type'] ?? '';
    if (contentType.includes('text/html')) out = { ...out, body: maskCsrfFields(out.body) };
  }

  // 6b. The readable double-submit token behind the CSRF header fallback
  //     (passesCsrf): issued once on HTML pages that can send something back,
  //     kept for the session.
  {
    const contentType = out.headers['Content-Type'] ?? out.headers['content-type'] ?? '';
    if (writesBack && contentType.includes('text/html')) {
      warnWebKitLoopback(req);
      const secure = actionTokenSecure(req);
      const name = secure ? `__Host-${CSRF_HEADER_COOKIE}` : CSRF_HEADER_COOKIE;
      const jar = req._pledgeReq?.cookies ?? parseCookies(req.headers);
      const existing = out.cookies ?? [];
      if (!jar[name] && !existing.some((c) => c.startsWith(`${name}=`))) {
        out = { ...out, cookies: [...existing, `${name}=${randomBase64(24).replace(/\+/g, '-').replace(/\//g, '_')}; SameSite=Strict; Path=/${secure ? '; Secure' : ''}`] };
      }
    }
  }

  // 6c. The request's id, also in the server log, on every answer.
  const requestId = req._pledgeReq?.headers['x-request-id'];
  if (requestId && !Object.keys(out.headers).some((k) => k.toLowerCase() === 'x-request-id')) {
    out = { ...out, headers: { ...out.headers, 'X-Request-Id': requestId } };
  }

  // 7. D-38: a cookie is for one visitor, whoever set it (middleware, the
  //    route or the steps above): no shared cache may keep the answer.
  return withoutSharedCookies(out);
}

function withoutSharedCookies(resp: PledgeResponse): PledgeResponse {
  const headers = Object.entries(resp.headers);
  if (!resp.cookies?.length && !headers.some(([k]) => k.toLowerCase() === 'set-cookie')) return resp;
  const rest = headers.filter(([k]) => !/^(?:cache-control|(?:.+-)?cdn-cache-control|surrogate-control|edge-control|x-accel-expires)$/i.test(k));
  const unstored = headers.some(([k, v]) => k.toLowerCase() === 'cache-control' && v.toLowerCase() === 'no-store');
  return { ...resp, headers: { ...Object.fromEntries(rest), 'Cache-Control': unstored ? 'no-store' : 'private, no-store' } };
}

/**
 * Injects the dev import map into an HTML response body. Only HTML bodies are
 * touched; the tag is placed right before `</head>` so it precedes every
 * `<script type="module">` (they all live in the body tail).
 */
function injectDevImportMap(
  body: PledgeResponse['body'],
  importMapTag: string,
  cspNonce: string | undefined,
  headers: Record<string, string>,
): PledgeResponse['body'] {
  const contentType = headers['Content-Type'] ?? headers['content-type'] ?? '';
  if (body == null || !contentType.includes('text/html')) return body;

  const nonceAttr = cspNonce ? ` nonce="${cspNonce}"` : '';
  const tag = importMapTag.replace(/<script(?=[\s>])/g, `<script${nonceAttr}`);

  if (typeof body === 'string') {
    if (body.includes('type="importmap"')) return body;
    const headEnd = body.indexOf('</head>');
    if (headEnd !== -1) return body.slice(0, headEnd) + tag + body.slice(headEnd);
    // No <head> (fragment/error shell) — an importmap still works anywhere
    // before the first module script; prepending is the safe fallback.
    return tag + body;
  }

  if (body instanceof ReadableStream) {
    return injectTagIntoStreamHead(body, tag);
  }
  return body;
}

/**
 * Streams `tag` into an HTML body right before `</head>`. Buffers only until
 * the needle is found (or a 64 KiB cap — streamed shells put </head> in the
 * first chunk) then passes the rest through untouched.
 */
function injectTagIntoStreamHead(body: ReadableStream<Uint8Array>, tag: string): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffered = '';
  let scanning = true;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (scanning) {
          const { done, value } = await reader.read();
          if (done) {
            scanning = false;
            if (buffered) controller.enqueue(encoder.encode(buffered));
            controller.close();
            return;
          }
          buffered += decoder.decode(value, { stream: true });
          const idx = buffered.indexOf('</head>');
          if (idx !== -1) {
            scanning = false;
            controller.enqueue(encoder.encode(buffered.slice(0, idx) + tag + buffered.slice(idx)));
            break;
          }
          if (buffered.length > 64 * 1024) {
            scanning = false;
            controller.enqueue(encoder.encode(buffered));
            break;
          }
        }
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });
}

/** Percent-decode a cookie value; malformed escapes yield the raw value instead of throwing. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseCookies(headers: Record<string, string>): Record<string, string> {
  const cookieHeader = headers['cookie'] ?? headers['Cookie'] ?? '';
  // No prototype: a cookie named `constructor` or `toString` is just a key.
  const cookies: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const part of cookieHeader.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    // Skip prototype-poisoning names; a malformed %-escape in one cookie must
    // not throw (it used to fail the entire request with a 500). The first
    // occurrence wins, as in browsers' own ordering (most specific path
    // first) — a later duplicate, e.g. one planted by a sibling subdomain,
    // cannot shadow it.
    if (name && name !== '__proto__' && !Object.prototype.hasOwnProperty.call(cookies, name)) {
      cookies[name] = safeDecode(rest.join('='));
    }
  }
  return cookies;
}

/** What a refused visitor reads in production, where the error's own message is not shown. */
function clientErrorText(status: number): string {
  if (status === 401) return 'You need to sign in to see this page.';
  if (status === 403) return 'You do not have access to this page.';
  return 'The request could not be completed.';
}

/**
 * Whether "Go home" leads out of an error page. Someone who is not signed in
 * may be sent round in circles (home often needs sign-in, or redirects to a
 * page that does), and the home page itself has no other place to offer.
 */
function homeCanHelp(status: number, pathname: string, config: PledgeConfig): boolean {
  if (status === 401) return false;
  if (status !== 403) return true;
  const path = canonicalPath(pathname);
  return ((config.i18n && extractLocale(path, config.i18n)?.pathWithoutLocale) || path) !== '/';
}

/** The reasons per field of kit's `ValidationError`, as `<Form>` and the API client read them. */
function fieldErrors(err: Error): { errors?: Record<string, string> } {
  const errors = (err as Error & { errors?: unknown }).errors;
  if (!errors || typeof errors !== 'object' || Array.isArray(errors)) return {};
  return { errors: Object.fromEntries(Object.entries(errors).filter((e): e is [string, string] => typeof e[1] === 'string')) };
}

/**
 * The answer to an HTTP error thrown by a route handler or middleware: JSON
 * (`{ error }`, the shape of kit's `HttpError.toResponse()`) for API-style
 * requests, an error page for the rest. The message is shown when the error
 * declares it safe (an HttpError with `toResponse()`) or in dev.
 */
function httpErrorResponse(err: Error, status: number, req: TransportRequest, isDev: boolean, config: PledgeConfig): PledgeResponse {
  const title = CLIENT_ERROR_TITLES[status] ?? 'Request Error';
  const safeMessage = typeof (err as Error & { toResponse?: unknown }).toResponse === 'function' || showErrorDetails(isDev);
  const accept = req.headers['accept'] ?? req.headers['Accept'] ?? '';
  const wantsJson = accept.includes('application/json') || req.url.pathname.startsWith('/api/') || !accept.includes('text/html');
  if (wantsJson) {
    return {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify({ error: safeMessage ? err.message : title, ...(status === 422 && safeMessage ? fieldErrors(err) : {}) }),
    };
  }
  return {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    body: renderErrorPage(isDev, status, title, showErrorDetails(isDev) ? err.message : clientErrorText(status), '', undefined, homeCanHelp(status, req.url.pathname, config)),
  };
}

/**
 * The response for a `redirect()`, `notFound()`, HTTP error or rejected
 * server-function input thrown by a server action or server function, or
 * null for a real failure (500). A redirect answers 303 to a no-JS form post
 * and `{ redirect }` JSON to the fetch client; the rest keep their 4xx.
 */
function actionControlFlowResponse(
  err: unknown,
  pledgeReq: PledgeRequest | undefined,
  isFormPost: boolean,
  origin: string,
  config: PledgeConfig,
  isDev: boolean,
): { status: number; response: PledgeResponse } | null {
  if (!(err instanceof Error)) return null;
  const pending = pledgeReq as (PledgeRequest & { _redirectDestination?: string; _notFoundCalled?: boolean }) | undefined;
  if (err.name === 'RedirectError') {
    const own = (err as Error & { destination?: unknown }).destination;
    const destination = typeof own === 'string' ? own : pending?._redirectDestination;
    if (destination) {
      const r = redirectResponse(destination, 303, config, origin);
      if (r.status !== 303) return { status: r.status, response: r };
      if (isFormPost) return { status: 303, response: { ...r, headers: { ...r.headers, 'Cache-Control': 'no-store' } } };
      return {
        status: 200,
        response: {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({ redirect: r.headers?.Location }),
        },
      };
    }
  }
  let status: number | null = null;
  if (err.name === 'NotFoundError' || pending?._notFoundCalled) status = 404;
  else if (err.name === 'ServerFnValidationError') status = 400;
  else status = clientErrorStatus(err) ?? httpErrorStatus(err);
  if (status === null) return null;
  const title = status === 400 && err.name === 'ServerFnValidationError' ? 'Invalid input' : (CLIENT_ERROR_TITLES[status] ?? 'Request Error');
  if (isFormPost) return { status, response: formErrorResponse(status, title) };
  return {
    status,
    response: {
      status,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: showErrorDetails(isDev) ? err.message : title }),
    },
  };
}

/**
 * The 4xx status of an HTTP error thrown while rendering a page, or null.
 * Recognises `pledgestack/kit`'s HttpError family by name (the kit is not a
 * dependency of the server), with an integer status from 400 to 499.
 */
function clientErrorStatus(err: unknown): number | null {
  if (!(err instanceof Error) || !/^(HttpError|UnauthorizedError|ForbiddenError)$/.test(err.name)) return null;
  const status = (err as Error & { status?: unknown }).status;
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500 ? status : null;
}

/**
 * Renders a user-friendly HTML error page.
 *
 * In dev mode, includes the error message and stack trace for debugging.
 * In production, shows a generic message without sensitive details.
 *
 * If a global-error.tsx module is available, it would be rendered here —
 * for now we use a built-in fallback that matches PledgeStack's styling.
 */
const CLIENT_ERROR_TITLES: Record<number, string> = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 410: 'Gone', 422: 'Unprocessable Content', 429: 'Too Many Requests' };

/** The 4xx status of an HttpError-shaped error (`status` + `toResponse()`), else null. */
export function httpErrorStatus(err: unknown): number | null {
  if (!(err instanceof Error)) return null;
  const e = err as Error & { status?: unknown; toResponse?: unknown };
  if (typeof e.toResponse !== 'function' || typeof e.status !== 'number') return null;
  return Number.isInteger(e.status) && e.status >= 400 && e.status <= 499 ? e.status : null;
}

function renderErrorPage(serverIsDev: boolean, status: number, title: string, message: string, devExtra = '', reference?: string, homeLink = true): string {
  return errorPage(showErrorDetails(serverIsDev), status, title, message, devExtra, reference, homeLink);
}
