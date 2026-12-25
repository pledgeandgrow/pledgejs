import type { Runtime, RenderMode } from './config';

export interface RouteMatch {
  /** The matched route path */
  pathname: string;
  /** Route parameters extracted from dynamic segments */
  params: Record<string, string>;
  /** The resolved route module */
  route: ResolvedRoute;
  /** What the page's `input` schemas gave (`checkPageInput`); its component gets these. */
  input?: import('./page-input').CheckedPageInput;
}

export interface ResolvedRoute {
  /** Absolute path to the route file */
  filePath: string;
  /** URL pattern (e.g. '/blog/[slug]') */
  pattern: string;
  /**
   * Source directory relative to the app dir, route groups included
   * (`'(shop)/cart'` for `app/(shop)/cart/page.tsx`, `''` at the root). The
   * layout tree is built from it, so `(shop)/layout.tsx` wraps only the
   * pages under `(shop)`; URL matching uses `pattern`. Unset on routes built
   * by hand, which then nest by `pattern`.
   */
  dir?: string;
  /** Render mode for this route */
  mode: RenderMode;
  /** Runtime for this route */
  runtime: Runtime;
  /** Whether this route is a layout */
  isLayout: boolean;
  /** Whether this route is an error boundary */
  isErrorBoundary: boolean;
  /** Whether this route is a loading state */
  isLoading: boolean;
  /** Whether this route is a not-found page */
  isNotFound: boolean;
  /** Absolute path to the loading.tsx for this segment, if any */
  loadingFilePath?: string;
  /** Absolute path to the error.tsx for this segment, if any */
  errorFilePath?: string;
  /** Absolute path to the not-found.tsx for this segment, if any */
  notFoundFilePath?: string;
  /** Absolute path to the head.tsx for this segment, if any */
  headFilePath?: string;
  /** Absolute path to the template.tsx for this segment, if any */
  templateFilePath?: string;
  /** Absolute path to the global-error.tsx for this segment, if any */
  globalErrorFilePath?: string;
  /** Absolute path to the opengraph-image.tsx for this segment, if any */
  opengraphImageFilePath?: string;
  /** Absolute path to the twitter-image.tsx for this segment, if any */
  twitterImageFilePath?: string;
  /** Parallel route slots: @slot -> resolved file path */
  slots?: Record<string, string>;
  /** Intercepting route metadata: number of levels to intercept (1=.., 2=..., 3=....) */
  interceptLevel?: number;
  /** Route segment metadata */
  metadata?: RouteMetadata;
}

export interface RouteMetadata {
  title?: string;
  description?: string;
  /** Route group for middleware matching */
  group?: string;
  /** Revalidate interval for ISR (in seconds), 0 = no revalidation */
  revalidate?: number;
  /** Whether this route should be statically generated */
  static?: boolean;
  /** Custom runtime override */
  runtime?: Runtime;
  /** Viewport metadata for this route */
  viewport?: Viewport;
}

export interface MiddlewareResult {
  /**
   * Headers added to the request, for the page or route that answers it
   * (`x-user-id`…). The browser does not get them. Only with `next: false`,
   * when the middleware itself answers, are they the answer's headers.
   */
  headers?: Record<string, string>;
  /**
   * Headers for the browser, on whatever answers (a redirect too); the
   * route's own win. Request headers (cookie, authorization, host,
   * forwarded…) are left out.
   */
  responseHeaders?: Record<string, string>;
  /** Rewrite the request to a different path */
  rewrite?: string;
  /** Redirect the request */
  redirect?: { destination: string; permanent?: boolean; status?: number };
  /** Whether to continue to the next middleware or route handler */
  next?: boolean;
}

export interface PledgeRequest {
  url: URL;
  method: string;
  /**
   * @deprecated Raw, unvalidated request headers. Read them through
   * `validate(schema, req.input.headers)` or declare a schema with
   * `defineApiRoute(handler, { validate: { headers } })` (ROADMAP goal 40).
   * Kept working for compatibility; under `security: 'strict'` reading any of
   * these raw fields throws.
   */
  headers: Record<string, string>;
  /**
   * @deprecated Raw, unvalidated request body. Use `req.input.body` with
   * `validate()` or `defineApiRoute(..., { validate: { body } })`.
   */
  body?: unknown;
  /**
   * @deprecated Raw route params. Use `req.input.params` with `validate()`
   * or `defineApiRoute(..., { validate: { params } })`.
   */
  params: Record<string, string>;
  /**
   * @deprecated Raw search params. Use `req.input.query` with `validate()`
   * or `defineApiRoute(..., { validate: { query } })`.
   */
  query: Record<string, string>;
  /**
   * @deprecated Raw cookies. Use `req.input.cookies` with `validate()` or
   * `defineApiRoute(..., { validate: { cookies } })`.
   */
  cookies: Record<string, string>;
  /**
   * Aborted when the request times out. Handlers performing expensive work
   * (DB calls, renders, fetches) should check `signal.aborted` and bail
   * early rather than continuing to consume CPU/memory after the client has
   * already received a 504.
   */
  signal?: AbortSignal;
  /**
   * Client IP resolved through the trustedProxies config — populated by the
   * request handler. Route code should prefer this over reading
   * `x-forwarded-for`/`x-real-ip` directly, which are client-spoofable when
   * no trusted proxy is configured.
   */
  ip?: string;
  /**
   * ROADMAP goal 40: the same params/query/headers/cookies/body as
   * `Untrusted` values — read them with `validate(schema, req.input.params)`.
   * Populated by the request handler; the raw fields above are deprecated
   * and remain only for compatibility (see docs/security.md, "Untrusted
   * request inputs").
   */
  input?: import('./untrusted').RequestInput;
}

/**
 * Per-render security context threaded from the request handler into the
 * render pipeline. Lets the framework stamp CSP nonces and SRI integrity
 * hashes on the <script> tags it emits.
 */
export interface RenderSecurity {
  /**
   * Per-request CSP nonce. Stamped as `nonce="..."` on executable <script>
   * tags and mirrored into the Content-Security-Policy header. Omit for
   * cached/ISR HTML — a nonce frozen into shared cached markup can never
   * match the next request's CSP nonce.
   */
  cspNonce?: string;
  /**
   * SRI integrity hashes keyed by URL path, e.g.
   * `{ '/__pledge__/client.js': 'sha384-...' }`. Stamped as `integrity="..."`
   * on matching <script src> / <link> tags. Safe for cached and static HTML
   * because the value is content-derived, not request-derived.
   */
  assetIntegrity?: Record<string, string>;
  /**
   * Mirrors `PledgeConfig.security === 'strict'`. When set,
   * `applyScriptSecurity` refuses (throws) on executable inline <script>
   * tags it cannot prove framework-owned — a non-nonced inline bootstrap
   * would be dead code under the strict CSP anyway, and silently emitting
   * one masks either a renderer bug or an injection.
   */
  strict?: boolean;
}

/**
 * Marks a function returned by `defineApiRoute` (pledgestack-api). The API
 * route dispatcher calls a marked `GET`/`POST`/… export with the framework's
 * `PledgeRequest` and converts its `PledgeResponse`; an unmarked export gets
 * a Web `Request` and must return a Web `Response`. `Symbol.for` so separate
 * copies of the packages agree on the key.
 */
export const PLEDGE_API_ROUTE: unique symbol = Symbol.for('pledgestack.apiRoute') as never;

export interface PledgeResponse {
  status: number;
  headers: Record<string, string>;
  body: string | ReadableStream<Uint8Array> | null;
  /** When true, body is a base64-encoded string (for binary content like images) */
  isBase64?: boolean;
  /**
   * Per-request CSP nonce used to stamp this response's <script> tags.
   * Runtime adapters pass it to applySecurityHeaders so the emitted CSP
   * includes the matching 'nonce-...' source.
   */
  cspNonce?: string;
  /**
   * Set-Cookie values, one per cookie. `headers` (a flat Record) cannot carry
   * multiple Set-Cookie headers, so cookies are surfaced here and emitted as
   * separate Set-Cookie headers by each runtime adapter.
   */
  cookies?: string[];
}

export interface I18nConfig {
  /** Supported locales (e.g. ['en', 'fr', 'de']) */
  locales: string[];
  /** Default locale when no prefix is present */
  defaultLocale: string;
  /** Whether to prefix the default locale in URLs (default: false) */
  localePrefix?: 'always' | 'as-needed';
  /** Path to i18n messages directory */
  messagesDir?: string;
}

export interface ServerContext {
  req: PledgeRequest;
  res: PledgeResponse;
  config: import('./config').PledgeConfig;
  locals: Record<string, unknown>;
}

export interface Viewport {
  width?: number | string;
  initialScale?: number;
  maximumScale?: number;
  userScalable?: boolean;
  themeColor?: string;
  colorScheme?: 'light' | 'dark' | 'only light' | 'only dark';
  viewportFit?: 'auto' | 'cover' | 'contain';
}
