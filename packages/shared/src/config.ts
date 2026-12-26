import type { I18nConfig } from './types';
import type { Framework } from './renderer';
import { checkRedirects } from './redirects';

export type Runtime = 'node' | 'edge';

export type RenderMode = 'ssr' | 'ssg' | 'rsc' | 'api';

export type OutputMode = 'standalone' | 'export';

export interface PledgeConfig {
  /** Root directory of the project */
  rootDir: string;
  /** Directory containing the app routes (default: 'app') */
  appDir: string;
  /** Directory containing public assets (default: 'public') */
  publicDir: string;
  /** Output directory for builds (default: '.pledge') */
  outDir: string;
  /** Default runtime for routes (default: 'node') */
  defaultRuntime: Runtime;
  /** UI framework (default and only value: 'react'). Kept so existing configs that say `framework: 'react'` still validate. */
  framework?: Framework;
  /**
   * How pages and layouts render on the server (docs/design/html-renderer-and-sprouts.md):
   * - `'react'` (default): React on the server, optionally with Server Components (`rsc`).
   * - `'html'`: PledgeJS's own renderer (`pledgestack/html`). Pages ship no
   *   JavaScript; interactive parts are sprouts (`*.sprout.tsx`), the only
   *   place React runs. Implies `rsc: false` and sprout-only hydration.
   */
  render?: 'react' | 'html';
  /** Whether to enable React Server Components (default: true; always false with `render: 'html'`) */
  rsc: boolean;
  /** Whether to enable Tailwind CSS (default: true) */
  tailwind: boolean;
  /** Output mode: 'standalone' for server, 'export' for static HTML (default: 'standalone') */
  output: OutputMode;
  /** i18n configuration */
  i18n?: I18nConfig;
  /**
   * The middleware file, relative to the project root (`'server/guard.ts'`).
   * Only this file is loaded, and the build and the server stop when it does
   * not exist. Default: `middleware.ts` or `middleware.js`, in the app folder
   * or beside it.
   */
  middlewarePath?: string;
  /** Plugins to extend the framework */
  plugins?: PledgePlugin[];
  /** PledgePack build/bundler configuration */
  pledgepack?: PledgePackConfig;
  /**
   * MDX pipeline options — filled in by the `pledgestack/mdx` plugin's
   * configResolved hook from MDXPluginOptions, giving PledgePack's MDX
   * transform (and the JS fallback pipeline) a channel to receive them.
   */
  mdx?: {
    /** Extract frontmatter before compiling (default: true) */
    frontmatter?: boolean;
    /** remark plugin names/paths for PledgePack's MDX transform */
    remarkPlugins?: string[];
    /** rehype plugin names/paths for PledgePack's MDX transform */
    rehypePlugins?: string[];
  };
  /** TypeScript path aliases (#231) — maps alias prefix to directory */
  alias?: Record<string, string>;
  /** Which bundler to use (default: 'pledgepack'). 'vite' is a pure-JS fallback for `pledge dev` where the native PledgePack binary can't be installed; it goes away on 2027-06-30, and `pledge build` refuses it unless `PLEDGE_ALLOW_VITE_BUILD` is set. */
  bundler?: 'pledgepack' | 'vite';
  /** Site URL for SEO (sitemap, robots.txt, canonical URLs) */
  siteUrl?: string;
  /**
   * Names the server answers to besides `siteUrl`'s host (with and without
   * `www.`), `localhost` and IP addresses, e.g. `['shop.example.com']`.
   * `*.example.com` covers every name below example.com; `*` turns the check
   * off. Any other `Host` gets a 421, so that a foreign page cannot point its
   * own name at this server (DNS rebinding). `/health`, `/ready` and
   * `/metrics` answer under any name. Without `siteUrl` and `allowedHosts`,
   * `pledge start` checks nothing and says so. In `pledge dev`, set it to open
   * the app under another name. In production, WebSockets are still taken from
   * pages of `siteUrl` only.
   */
  allowedHosts?: string[];
  /**
   * The address form of pages (default `false`: `/about`). The other form
   * (`/about/`) redirects to it with a 308, so search engines see one page.
   * `true` picks `/about/`; `'ignore'` answers both, without a redirect.
   */
  trailingSlash?: boolean | 'ignore';
  /**
   * Old addresses and where they lead: `[{ from: '/blog/:slug', to: '/news/:slug' }]`.
   * Permanent (308) unless `status` says otherwise; query strings are kept.
   * Loops are refused at startup.
   */
  redirects?: import('./redirects').RedirectRule[];
  /**
   * What crawlers of AI companies may read, in `robots.txt`: `'allow'`
   * (default), `'no-training'` (AI search and assistants, not the ones that
   * collect training data) or `'block'`.
   */
  aiCrawlers?: 'allow' | 'no-training' | 'block';
  /**
   * Serves `/llms.txt`, a list of the public pages for AI tools, and each of
   * those pages as Markdown at its address plus `.md`. Off by default. The
   * title and description default to the root layout's; `details` is Markdown
   * placed before the list.
   */
  llms?: boolean | { title?: string; description?: string; details?: string };
  /**
   * Whether search engines may list this deployment. `false` sends
   * `X-Robots-Tag: noindex` with every answer. By default preview deployments
   * are kept out: Vercel and Netlify previews, and any server started with
   * `PLEDGE_NOINDEX=1`.
   */
  indexable?: boolean;
  /** What `/rss.xml`, `/atom.xml` and `/feed.json` say about themselves. The title and description default to the root layout's. */
  feed?: { title?: string; description?: string; author?: string; language?: string };
  /**
   * Security posture profile (default: 'standard').
   *
   * 'strict' is the high-security profile: it fails config resolution if any
   * protection is explicitly disabled (securityHeaders, csrf,
   * bruteForceProtection, rateLimit, supplyChain: 'off', cspReportOnly,
   * allowedHosts: ['*'], any `unsafe` key) or if a session has no secret or
   * no shared store. It forces `supplyChain: 'strict'`, limits requests that
   * change something when `rateLimit` is unset, and —
   * at `pledge build` — refuses the `PLEDGE_ALLOW_VITE_BUILD` escape hatch,
   * so a Vite production build cannot be forced by environment alone.
   * Reading request input that no schema has checked (`req.params`,
   * `cookies()` and the like) throws: use `validate(schema, req.input.x)`.
   * Use it for regulated/high-threat deployments; accept the tightened
   * defaults or fix the flagged config rather than working around them.
   */
  security?: 'standard' | 'strict';
  /**
   * Framework session configuration — consumed by
   * `createSessionManager` from `pledgestack/auth`, which builds a
   * `SessionManager` wired to these options. `store` is what turns
   * stateless HMAC cookies into revocable server-side sessions
   * (logout-all-devices, compromise response).
   */
  session?: PledgeSessionConfig;
  /** Security headers configuration — when true, auto-applies default security headers to all responses (default: true) */
  securityHeaders?: boolean;
  /**
   * ROADMAP-2 goals 102–104: default client hydration for pages built with
   * pledgepack >= 0.5 (CONTRACT-V3). `full` (default) hydrates the whole
   * page from a per-route entry; `islands` ships only the `*.island.tsx`
   * components the page imports; `none` ships no JS. A page overrides it
   * with `export const hydration = '…'`.
   */
  hydration?: 'full' | 'islands' | 'none';
  /**
   * ROADMAP-2 goal 145: cross-origin isolation headers. Defaults: COOP
   * `same-origin-allow-popups` (OAuth popups keep working), CORP
   * `same-origin`, the restrictive `Permissions-Policy`, and no COEP —
   * except under `security: 'strict'`, which sends COEP `credentialless`
   * (cross-origin subresources load without cookies; cross-origin iframes
   * must opt in, so it is off by default). Each header can be overridden
   * or turned off (`false`) here — the documented opt-out.
   */
  isolationHeaders?: {
    coop?: 'same-origin' | 'same-origin-allow-popups' | 'unsafe-none' | false;
    corp?: 'same-origin' | 'same-site' | 'cross-origin' | false;
    coep?: 'credentialless' | 'require-corp' | false;
    permissionsPolicy?: string | false;
  };
  /**
   * CSRF protection (default: true): a write sent by a page of another site is
   * refused, with or without cookies. Decoupled from `securityHeaders`.
   * `false` turns it off for the whole app; for one route use
   * `export const csrf = false` in its `route.ts`. Origins in `cors.origins`
   * may write to API routes without cookies.
   */
  csrf?: boolean;
  /** Partial Prerendering — prerender static shell at build time, stream dynamic holes at request time (default: false) */
  ppr?: boolean;
  /** Bot detection — auto-detect and challenge bots (default: false — UA heuristics false-positive too easily for a safe default) */
  botDetection?: boolean;
  /**
   * Rate limiting. `true`/object enables limiting on ALL requests; the object
   * sets maxTokens/refillRate. Regardless of this setting, the server-action
   * RPC endpoint is always rate limited (default 100 burst / 2 per second per
   * client) unless `rateLimit: false` disables that too.
   */
  rateLimit?: boolean | {
    maxTokens?: number;
    refillRate?: number;
    /**
     * Limit only these HTTP methods (e.g. `['POST','PUT','PATCH','DELETE']`).
     * Omit to limit every request. Mutation-scoped limiting protects
     * state-changing endpoints without throttling page views and asset
     * fetches — `security: 'strict'` uses this by default.
     */
    methods?: string[];
    /**
     * Shared limiter store (ROADMAP goal 77) — e.g. `redisRateLimitStore`
     * from `pledgestack/server`. Without one, limits are per process.
     */
    store?: RateLimitStoreLike;
    /**
     * Accept the per-process memory store in production deliberately
     * (single-instance deployments; `PLEDGE_ALLOW_PROCESS_RATE_LIMIT=1` does
     * the same). Otherwise `pledge start` refuses it in production under
     * every security profile; with it, `pledge start` only warns.
     */
    allowPerProcessStore?: boolean;
  };
  /**
   * Forensics hook for the server-action/RPC endpoint: invoked once per
   * terminal outcome (success, failure, unknown action) with the action ID
   * and request metadata. Exceptions thrown by the hook are swallowed — an
   * audit sink must never break the request it observes.
   */
  actionAudit?: (event: ActionAuditEvent) => void;
  /** Brute force protection — auto-protect auth endpoints (/login, /auth/*). Default: true. */
  bruteForceProtection?: boolean;
  /**
   * Trusted reverse-proxy addresses (IPs or IPv4 CIDRs, e.g.
   * `['10.0.0.0/8', '203.0.113.10']`). Client-supplied forwarding headers
   * (`X-Forwarded-For`, `X-Real-IP`, `X-Forwarded-Proto`) are only honored
   * when the direct peer is trusted — when unset, only private/loopback
   * peers are trusted. Set this when running behind Cloudflare, a public
   * load balancer, or an ingress whose address isn't in a private range.
   */
  trustedProxies?: string[];
  /**
   * Supply-chain audit at `pledge build` time: 'warn' (default) scans for
   * leaked secrets and license violations and prints warnings; 'strict'
   * fails the build on findings; 'off' disables the scan.
   */
  supplyChain?: 'off' | 'warn' | 'strict';
  /** CDN cache purge — run after a successful `pledge build`, for the addresses in `paths`; without `paths` it is skipped with a warning */
  cdn?: CdnConfig;
  /**
   * Block or allow visitors by country. `pledge start` answers 403 to pages,
   * files, server functions and WebSockets; `/health`, `/ready` and `/metrics`
   * stay open, and `pledge dev` lets everyone in. The country comes from a
   * header of your CDN or proxy (Cloudflare, Vercel and CloudFront are
   * known), read only from a peer that `trustedProxies` trusts. Without one,
   * `allow` refuses everyone and `block` nobody. Answers your CDN serves from
   * its own cache never reach the server: restrict those at the CDN.
   */
  geoRestriction?: GeoRestrictionSettings;
  /** CORS configuration for API routes. Omit to leave CORS unenforced. */
  cors?: PledgeCorsConfig;
  /**
   * Content-Security-Policy directives (directive name → value), e.g.
   * `{ 'default-src': "'self'", 'script-src': "'self' 'unsafe-inline'" }`.
   * Applied when `securityHeaders` is enabled; falls back to a restrictive
   * built-in default policy when omitted.
   */
  csp?: Record<string, string>;
  /**
   * Emit the framework CSP as `Content-Security-Policy-Report-Only` instead
   * of enforcing it (default: false). Violation reports are collected by the
   * built-in `/__pledge__/csp-report` endpoint — use this to trial strict CSP
   * on an existing app before enforcing.
   */
  cspReportOnly?: boolean;
  /**
   * External hosts `redirect()` may send users to. Relative paths and
   * same-origin absolute URLs are always allowed; anything else requires an
   * explicit host entry (e.g. `['accounts.google.com']` for an OAuth flow).
   * Prevents open-redirect abuse of `redirect(searchParams.get('next'))`.
   */
  allowedRedirects?: string[];
  /**
   * Additional paths covered by brute-force protection, beyond the built-in
   * ones: /login, /log-in, /signin, /sign-in, /auth, /signup, /sign-up,
   * /register, /reset, /reset-password, /forgot-password, /verify, /otp, /2fa
   * and /mfa, also under /api and /api/v1. Matched exactly or as a path prefix
   * (entry + '/'). Only a 401 answer to a POST counts as a failed attempt;
   * `pledge doctor` names sign-ins the protection does not reach.
   */
  authPaths?: string[];
  /**
   * Mask 403 responses as 404 (default: false). Prevents attackers from
   * enumerating protected resources by probing — the existence of a route
   * is not revealed by a different status code.
   */
  maskForbidden?: boolean;
  /**
   * HTTP-level response compression (default: true). Responses that mutate
   * credentials (any Set-Cookie) always skip compression regardless — the
   * BREACH side-channel leaks body secrets via compressed length. Set to
   * false to disable compression entirely.
   */
  compression?: boolean;
  /**
   * Environment variable validation schema. When set, `pledge build` and
   * `pledge start` validate required env vars before proceeding, failing
   * fast with a clear error instead of crashing at runtime when a missing
   * `DATABASE_URL` (or similar) is first accessed (#49).
   */
  envSchema?: Record<string, EnvVarSchema>;
  /**
   * Capability grants (ROADMAP goal 44, CONTRACT §3). Keys of `modules` are
   * POSIX globs relative to the project root; values are capability strings
   * (`fs`, `fs:read[:path]`, `fs:write[:path]`, `net`, `net:<host>`,
   * `process`, `env`, `eval`, `db`). Routes can also declare their own
   * with `export const capabilities = [...] as const`. PledgePack fails the
   * build when a module reaches an ungranted capability (PP-CAP-001);
   * `net:<host>` and `fs:*:<path>` qualifiers are enforced at run time by
   * the egress allowlist and Node's permission model.
   */
  capabilities?: {
    modules?: Record<string, string[]>;
    packages?: Record<string, string[]>;
    /** App-code default. Standard: ['db','env','net']; strict: []. */
    defaultApp?: string[];
    /** npm-package default (default: [] — supply-chain defence). */
    defaultPackage?: string[];
  };
  /** Per-route client JS budgets, in bytes after brotli (ROADMAP goal 79, PP-BUD-001). */
  jsBudgets?: { default?: number; routes?: Record<string, number> };
  /**
   * Runtime outbound-network allowlist (ROADMAP goal 46). Hosts from route
   * `net:<host>` capabilities are always included. Enforced when every
   * grant is host-qualified or `enforce: true`.
   */
  egress?: { allow?: string[]; enforce?: boolean };
  /**
   * ROADMAP-2 goal 147: the SSRF guard `pledge start` installs on the
   * server's `fetch` (on by default). Private, loopback and link-local
   * addresses are refused after DNS resolution, the resolved address is
   * pinned for the connection (no DNS rebinding) and every redirect hop is
   * re-checked. `allowHosts` names internal services that may be reached
   * on private addresses (their redirects are still checked).
   */
  ssrf?: { allowHosts?: string[]; allowPrivate?: boolean; allowLoopback?: boolean };
  /**
   * ROADMAP goal 62: the app's onion service, e.g.
   * `'http://<56-char-v3-address>.onion'`. When set, HTML responses served
   * over HTTPS carry `Onion-Location: <onion>/<same path>` so Tor Browser
   * offers the onion site. Validated at config resolve time.
   */
  onionLocation?: string;
  /**
   * Onion mode: serve the app as a Tor onion service (see docs/onion.md and
   * `pledge onion torrc`). Requests arriving on the onion listener get the
   * onion origin, are rate-limited per Tor circuit instead of per IP (every
   * onion visitor arrives from 127.0.0.1), and carry fewer identifying
   * headers. With `siteUrl` set to the onion address the app is
   * onion-only: no other listener is opened.
   */
  onion?: OnionConfig;
  /**
   * Tripwires (docs/security.md): decoy paths (`/wp-admin`, `/.env`, …) and a
   * decoy form field that real visitors never touch. A hit is recorded (see
   * `onTrip`, or kit's `tripwireAuditHook` for the hash-chained audit log)
   * and answered exactly like any unknown page, so the prober learns
   * nothing. `true` turns them on with the defaults.
   */
  tripwires?: boolean | TripwireConfig;
  /**
   * Serve the build's attestation (`pledge report attest`) at
   * `/.well-known/pledge-attestation.json`, with the hashes of the files
   * browsers download at `/.well-known/pledge-public-files.json`, so anyone
   * can check the live site with `pledge report verify --url`. The
   * attestation names the app, its version and commit. Default false.
   */
  publishAttestation?: boolean;
  /**
   * ROADMAP goal 58: request-log privacy. IP addresses are truncated
   * (IPv4 /24, IPv6 /48) by default; `'omit'` drops them. Full addresses
   * only through `unsafe.fullIpLogging: true`.
   */
  logging?: { ip?: 'truncate' | 'omit' };
  /**
   * ROADMAP goal 48: run `pledge start` inside an OS sandbox built from the
   * declared capabilities. `'landlock'` (Linux only) launches the server
   * through landrun or bubblewrap with a filesystem/network profile;
   * `pledge start` refuses clearly when no launcher is available.
   * Equivalent to `pledge start --sandbox`.
   */
  sandbox?: 'landlock' | false;
  /**
   * ROADMAP-2 goal 184: how many app instances (processes, containers)
   * serve this app. Above 1, `pledge doctor` fails when sessions, rate
   * limits, caches or jobs live in process memory. `PLEDGE_INSTANCES`
   * overrides it at deploy time.
   */
  instances?: number;
  /**
   * Explicit security opt-outs (ROADMAP goal 51). There is no other way to
   * turn these protections off, and each one set here logs a warning at
   * startup. Under `security: 'strict'` every key is refused.
   */
  unsafe?: UnsafeOptOuts;
}

/** ROADMAP goal 51: the only switches that weaken a default protection. */
export interface UnsafeOptOuts {
  /** Drop `require-trusted-types-for 'script'` from the default CSP. */
  trustedTypes?: false;
  /** Do not install the runtime egress allowlist. */
  egress?: false;
  /** Do not install the SSRF guard on server `fetch` (goal 147). */
  ssrfGuard?: false;
  /** Do not run `pledge start` under Node's permission model. */
  nodePermission?: false;
  /** Let pledgepack emit inline scripts (CSP inline_scripts: allow). */
  inlineScripts?: 'allow';
  /** Disable CSRF origin checks (replaces the legacy `csrf: false`). */
  csrf?: false;
  /** Disable the default security headers (replaces `securityHeaders: false`). */
  securityHeaders?: false;
  /** Log full client IP addresses instead of truncated ones (ROADMAP goal 58). */
  fullIpLogging?: true;
}

/** A rate-limit store shared across instances (ROADMAP goal 77). */
export interface RateLimitStoreLike {
  /** True when the store is shared across processes/instances (e.g. Redis). */
  readonly shared: boolean;
  hit(
    key: string,
    maxTokens: number,
    refillRate: number,
  ): { allowed: boolean; remaining: number; retryAfterMs: number } | Promise<{ allowed: boolean; remaining: number; retryAfterMs: number }>;
}

/**
 * ROADMAP goal 51: lists every protection the config turns off, through
 * `unsafe` or the legacy boolean switches. `pledge start`/`pledge dev`
 * print each one as a warning; strict mode refuses them at resolve time.
 */
export function listSecurityOptOuts(config: Partial<PledgeConfig>): string[] {
  const out: string[] = [];
  const u = config.unsafe ?? {};
  if (u.trustedTypes === false) out.push('unsafe.trustedTypes: Trusted Types are not enforced');
  if (u.egress === false) out.push('unsafe.egress: outbound requests are not restricted to declared hosts');
  if (u.ssrfGuard === false) out.push('unsafe.ssrfGuard: server fetch can reach private and loopback addresses');
  if (u.nodePermission === false) out.push('unsafe.nodePermission: pledge start runs without the Node permission model');
  if (u.inlineScripts === 'allow') out.push('unsafe.inlineScripts: inline <script> tags are allowed in build output');
  if (u.fullIpLogging === true) out.push('unsafe.fullIpLogging: full client IP addresses are written to logs');
  if (u.csrf === false || config.csrf === false) out.push('CSRF origin checks are disabled');
  if (u.securityHeaders === false || config.securityHeaders === false) out.push('default security headers are disabled');
  if (config.cspReportOnly === true) out.push('CSP is report-only (not enforced)');
  if (config.allowedHosts?.includes('*')) out.push('allowedHosts: any host name is answered');
  if (config.bruteForceProtection === false) out.push('brute-force protection is disabled');
  if (config.rateLimit === false) out.push('rate limiting (including the action endpoint) is disabled');
  if (config.supplyChain === 'off') out.push('the supply-chain audit is disabled');
  return out;
}

/**
 * One terminal outcome on the server-action/RPC endpoint, delivered to
 * `PledgeConfig.actionAudit` for forensic logging/metrics.
 */
export interface ActionAuditEvent {
  /** The `X-Pledge-Action-Id` the caller requested (resolved id, not echoed input). */
  actionId: string;
  /** Which registry served the call, or 'unknown' for allowlist rejects. */
  kind: 'server-fn' | 'action' | 'unknown';
  /** Resolved client identifier (trusted-proxy aware). */
  clientIdentifier: string;
  /** Whether the dispatched call succeeded. */
  ok: boolean;
  /** HTTP status returned to the caller. */
  status: number;
  /** Wall-clock dispatch time in milliseconds (0 for pre-dispatch rejects). */
  durationMs: number;
}

/** CORS configuration — mirrors `CorsConfig` in pledgestack-server's cors.ts. */
export interface PledgeCorsConfig {
  /** Allowed origins (e.g. ['https://example.com']). Use ['*'] for any origin. */
  origins: string[];
  /** Allowed methods (default: GET, POST, PUT, DELETE, PATCH, OPTIONS) */
  methods?: string[];
  /** Allowed headers (default: Content-Type, Authorization, X-Pledge-CSRF) */
  allowedHeaders?: string[];
  /** Headers exposed to the client */
  exposedHeaders?: string[];
  /** Whether to allow credentials (cookies, Authorization) */
  credentials?: boolean;
  /** Max age for preflight cache (seconds, default: 86400) */
  maxAge?: number;
}

/**
 * Geo-restriction configuration — block or allow requests by ISO country code.
 */
export interface GeoRestrictionSettings {
  /** Mode: 'block' blocks listed countries, 'allow' only allows listed countries */
  mode: 'block' | 'allow';
  /** ISO country codes of two letters, such as `'FR'` */
  countries: string[];
  /** Custom message for blocked requests */
  blockMessage?: string;
  /** The header your proxy puts the country code in. Have the proxy overwrite it, or visitors can send their own. */
  countryHeader?: string;
}

/**
 * CDN cache purge configuration.
 * Mirrors `CdnPurgeOptions` in pledgestack-server's cdn-purge.ts (shared here
 * so PledgeConfig has a real, checked shape instead of an `unknown` bag).
 */
export interface CdnConfig {
  /** CDN provider */
  provider: 'cloudflare' | 'fastly' | 'vercel' | 'netlify';
  /** API token */
  token: string;
  /** Zone ID (Cloudflare) or Service ID (Fastly) */
  zoneId?: string;
  /** Additional provider-specific options */
  endpoint?: string;
  /** URLs/paths to purge after build. If omitted, the purge step is skipped with a warning. */
  paths?: string[];
}

/**
 * PledgePack build/bundler configuration.
 *
 * These fields are passed to PledgePack's Rust binary via CLI flags
 * or a JSON config file. PledgeJS reads them from pledge.config.ts
 * and forwards them to `pledge build` / `pledge serve`.
 */
export interface PledgePackConfig {
  /** Target framework for transforms (only 'react') */
  framework?: 'react';
  /** Generate source maps in production (default: false) */
  sourceMaps?: boolean;
  /** Environment variable prefix for client-side exposure (default: 'PUBLIC_') */
  envPrefix?: string;
  /** Enable gzip compression for static assets (default: true) */
  compressGzip?: boolean;
  /** Enable brotli compression for static assets (default: true) */
  compressBrotli?: boolean;
  /** Dev server configuration */
  devServer?: {
    /** Internal port of the PledgePack dev server, behind the app's port (default: a free one). `pledge dev` stops when a port set here is taken. */
    port?: number;
    /** Hostname for PledgePack dev server (default: 'localhost') */
    host?: string;
    /** Enable HMR WebSocket (default: true) */
    hmr?: boolean;
  };
  /** Production server configuration */
  server?: {
    /** Number of worker processes (default: CPU count) */
    workers?: number;
    /** Max request body size in bytes (default: 1MB) */
    maxBodySize?: number;
    /** Request timeout in seconds (default: 30) */
    timeout?: number;
  };
  /** Edge bundle configuration */
  edge?: {
    /** Target platform for edge bundle */
    target?: 'cloudflare' | 'vercel' | 'deno' | 'lambda' | 'netlify';
    /** Exclude Node.js built-in modules (default: true) */
    excludeNodeBuiltins?: boolean;
    /** Polyfills to include for Node.js APIs */
    polyfills?: string[];
  };
}

export interface PledgePlugin {
  name: string;
  /** Hook called during config resolution */
  configResolved?: (config: PledgeConfig) => PledgeConfig | void;
  /** Hook called during build start */
  buildStart?: (config: PledgeConfig) => void | Promise<void>;
  /** Hook called after build completes */
  buildEnd?: (config: PledgeConfig) => void | Promise<void>;
  /** Hook called during dev server setup */
  configureServer?: (server: PluginServerContext) => void | Promise<void>;
  /** Hook called before rendering a page */
  renderStart?: (ctx: PluginRenderContext) => void | Promise<void>;
  /** Hook called after rendering a page, before sending response */
  renderEnd?: (ctx: PluginRenderContext, html: string) => string | Promise<string>;
  /** Hook called when a route is matched, before handler execution */
  routeMatch?: (ctx: PluginRouteContext) => PluginRouteContext | void | Promise<PluginRouteContext | void>;
  /** Hook called on a fetch() call for caching/interception */
  fetchIntercept?: (url: string, init: RequestInit) => Response | null | Promise<Response | null>;
  /** Hook called to transform the HTML output */
  transformHtml?: (html: string, ctx: PluginRenderContext) => string | Promise<string>;
  /** Hook called to transform the client bundle */
  transformClientBundle?: (code: string) => string | Promise<string>;
}

export interface PluginServerContext {
  config: PledgeConfig;
  /** The HTTP server instance */
  httpServer: unknown;
  /** Reload the handler (invalidate module cache) */
  reload: () => void;
  /** The dev server port */
  port: number;
}

export interface PluginRenderContext {
  config: PledgeConfig;
  url: URL;
  pathname: string;
  params: Record<string, string>;
  status: number;
  headers: Record<string, string>;
}

export interface PluginRouteContext {
  config: PledgeConfig;
  pathname: string;
  method: string;
  params: Record<string, string>;
  /** Request headers (lower-cased keys), so hooks can identify the client. */
  headers: Record<string, string>;
  /** Best-available client IP, when the runtime can determine one. */
  ip?: string;
  /** Set to short-circuit the request */
  response?: { status: number; body: string };
}


export type DeepPartial<T> = {
  [P in keyof T]?: T[P] extends object ? DeepPartial<T[P]> : T[P];
};

/**
 * Session configuration — mirrors `AuthConfig` in `pledgestack-auth`, kept
 * structural here so shared has no dependency on the auth package.
 */
export interface PledgeSessionConfig {
  /**
   * Signing secret. Falls back to the `PLEDGE_SESSION_SECRET` env var when
   * unset. Required whenever sessions are used — under `security: 'strict'`
   * a configured `session` block without a resolvable secret is an error.
   */
  secret?: string;
  /** Retired secrets still accepted for verification (key rotation). */
  previousSecrets?: string[];
  /** Encrypt the session payload with AES-256-GCM (default: false). */
  encrypt?: boolean;
  /** Cookie name (default: '__pledge_session'). */
  cookieName?: string;
  /** Session TTL in seconds (default: 7 days). */
  ttl?: number;
  /**
   * Server-side session record store — enables real revocation:
   * - `'memory'`: per-process in-memory store (single-instance only)
   * - `'redis'` / `{ url }`: Redis via `ioredis` (or `redis`) — install the
   *   driver; used for multi-instance deployments
   * - a `{ get, set, delete }` object: any `SecurityKeyValueStore`-compatible
   *   store (e.g. `createSecurityStore`-wrapped KV client)
   * Omit for stateless HMAC cookies (no early revocation).
   */
  store?:
    | 'memory'
    | 'redis'
    | { url?: string; keyPrefix?: string }
    | {
        get(key: string): Promise<string | null>;
        set(key: string, value: string, ttlMs?: number): Promise<void>;
        delete(key: string): Promise<void>;
      };
  /** Cookie attributes (defaults: HttpOnly, Secure, SameSite=lax, path=/). */
  cookie?: {
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: 'strict' | 'lax' | 'none';
    path?: string;
    domain?: string;
  };
}

export type UserConfig = DeepPartial<PledgeConfig> & {
  rootDir?: string;
};

export interface TripwireEvent {
  /** `path`: a decoy path was requested; `form-field`: a form post filled the decoy field. */
  kind: 'path' | 'form-field';
  method: string;
  path: string;
  /** Client identifier (truncated like other logs unless full IP logging is on). */
  clientIdentifier: string;
  at: string;
}

export interface TripwireConfig {
  /** Decoy paths, added to the defaults. A path the app really serves is never a decoy. */
  paths?: string[];
  /** The built-in decoys (WordPress, PHP admin, .env, .git, cloud credentials…). Default true. */
  defaults?: boolean;
  /** Check the decoy field (`FORM_DECOY_FIELD`) on form posts to actions. Default true. */
  formField?: boolean;
  /**
   * Seconds during which a client that tripped gets the not-found page for
   * every request. Default 0 (record only). Clients behind one address
   * (offices, carrier NAT) share the block: keep it short.
   */
  block?: number;
  /** Where hits go. Default: one warning line on stderr. */
  onTrip?: (event: TripwireEvent) => void;
}

export interface OnionConfig {
  /** The onion service's origin: `http://<56-char v3 address>.onion`. */
  address: string;
  /**
   * Where Tor's `HiddenServicePort` points: a port on 127.0.0.1 (default
   * 3080) or a unix socket path. Never a public interface.
   */
  listen?: number | string;
  /**
   * Tor sends each connection's circuit ID in a PROXY protocol header
   * (`HiddenServiceExportCircuitID haproxy`, which `pledge onion torrc`
   * writes). Rate limits and lockouts are then kept per circuit. Default
   * true: connections without the header are refused. With false, every
   * onion visitor shares one rate-limit bucket.
   */
  circuitIds?: boolean;
  /**
   * Fail the build when a page loads anything from a clearnet host, and
   * restrict the CSP to the app and other onion hosts. Default true.
   */
  noClearnet?: boolean;
  /** Tor's proof-of-work defense under load (`pledge onion torrc`). Default on. */
  pow?: false | { queueRate?: number; queueBurst?: number };
}

/** Whether a URL's host is an onion address. */
export function isOnionUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    return new URL(value).hostname.endsWith('.onion');
  } catch {
    return false;
  }
}

/** Validates `config.onion`; returns it normalised (address as an origin). */
export function validateOnionConfig(onion: OnionConfig): OnionConfig {
  if (!onion || typeof onion.address !== 'string') throw new Error('onion.address is required: the http://<v3 address>.onion origin');
  const address = validateOnionLocation(onion.address);
  if (new URL(address).pathname !== '/') throw new Error('onion.address must be an origin, without a path');
  const listen = onion.listen ?? 3080;
  if (typeof listen === 'number' && (!Number.isInteger(listen) || listen < 1 || listen > 65535)) throw new Error('onion.listen must be a port (1-65535) or a unix socket path');
  if (typeof listen === 'string' && !listen.trim()) throw new Error('onion.listen must not be empty');
  return { ...onion, address: new URL(address).origin, listen };
}

/**
 * ROADMAP goal 62: validates a `onionLocation` config value — an
 * `http(s)://<56-char v3 address>.onion` origin, optionally with a path.
 * Returns the normalised URL or throws.
 */
export function validateOnionLocation(value: string): string {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new Error(`onionLocation must be an absolute http(s)://….onion URL, got ${JSON.stringify(value)}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('onionLocation must use http: or https:');
  }
  if (!/^[a-z2-7]{56}\.onion$/.test(u.hostname)) {
    throw new Error('onionLocation host must be a v3 onion address (56 base32 characters + ".onion")');
  }
  if (u.username || u.password || u.search || u.hash) {
    throw new Error('onionLocation must not carry credentials, a query or a fragment');
  }
  return u.origin + (u.pathname === '/' ? '' : u.pathname);
}

export const DEFAULT_CONFIG: PledgeConfig = {
  // A getter, not `process.cwd()`: the client bundle imports this module
  // through the shared barrel, and a call at load time throws
  // "process is not defined" in the browser. Read when the config resolves.
  get rootDir() {
    return process.cwd();
  },
  appDir: 'app',
  publicDir: 'public',
  outDir: '.pledge',
  defaultRuntime: 'node',
  framework: 'react',
  rsc: true,
  tailwind: true,
  output: 'standalone',
  bundler: 'pledgepack',
  securityHeaders: true,
  alias: {
    '@/app/*': 'app/*',
    '@/lib/*': 'lib/*',
    '@/components/*': 'components/*',
    '@/styles/*': 'styles/*',
    '@/utils/*': 'utils/*',
  },
};

export function resolveConfig(userConfig: UserConfig): PledgeConfig {
  const config = { ...DEFAULT_CONFIG, ...userConfig };
  // render: 'html' has no Server Components: drop the default `rsc: true`
  // (an explicit `rsc: true` stays, so validateConfig can report the conflict).
  if (userConfig.render === 'html' && userConfig.rsc !== true) config.rsc = false;
  // Deep merge alias config with defaults (#231)
  if (userConfig.alias || config.alias) {
    config.alias = { ...DEFAULT_CONFIG.alias, ...userConfig.alias };
  }
  if (userConfig.plugins) {
    for (const plugin of userConfig.plugins) {
      if (plugin.configResolved) {
        const result = plugin.configResolved(config);
        if (result) Object.assign(config, result);
      }
    }
  }
  if (config.unsafe?.csrf === false) config.csrf = false;
  if (config.unsafe?.securityHeaders === false) config.securityHeaders = false;
  if (config.onionLocation !== undefined) config.onionLocation = validateOnionLocation(config.onionLocation);
  if (config.onion !== undefined) {
    config.onion = validateOnionConfig(config.onion);
    // A clearnet site advertises its onion service; an onion-only site is its onion service.
    if (config.onionLocation === undefined && config.siteUrl && !isOnionUrl(config.siteUrl)) config.onionLocation = config.onion.address;
  }
  applySecurityProfile(config, userConfig);
  return config;
}

/**
 * Enforces the `security: 'strict'` profile. Anything the user explicitly
 * weakened is a hard error (they asked for strict — silently re-enabling
 * would mask a real misconfiguration); unset knobs get strict defaults.
 */
function applySecurityProfile(config: PledgeConfig, userConfig: UserConfig): void {
  if (config.security !== 'strict') return;

  const violations: string[] = [];
  if (userConfig.securityHeaders === false) violations.push('securityHeaders: false');
  if (userConfig.csrf === false) violations.push('csrf: false');
  if (userConfig.bruteForceProtection === false) violations.push('bruteForceProtection: false');
  if (userConfig.allowedHosts?.includes('*')) violations.push("allowedHosts: ['*']");
  if (userConfig.cspReportOnly === true) violations.push('cspReportOnly: true (strict enforces CSP, it does not only report)');
  if (userConfig.supplyChain === 'off') violations.push("supplyChain: 'off'");
  if (userConfig.rateLimit === false) violations.push('rateLimit: false');
  for (const [key, value] of Object.entries(userConfig.unsafe ?? {})) {
    if (value !== undefined) violations.push(`unsafe.${key}`);
  }
  if (
    config.session !== undefined &&
    !config.session.secret &&
    !process.env.PLEDGE_SESSION_SECRET
  ) {
    violations.push('session without secret (set session.secret or PLEDGE_SESSION_SECRET)');
  }
  // Stateless HMAC sessions cannot be revoked — under strict, a configured
  // session block must use a real server-side store (Redis/KV/custom object),
  // not the per-process 'memory' store and not the stateless default.
  if (
    config.session !== undefined &&
    (config.session.store === undefined || config.session.store === 'memory')
  ) {
    violations.push(
      "session without a revocation-capable store (set session.store to 'redis' or a SecurityKeyValueStore — 'memory' and stateless cookies are per-instance only)",
    );
  }
  if (violations.length > 0) {
    throw new Error(
      `pledge.config: security: 'strict' conflicts with explicit settings — ${violations.join(', ')}. ` +
        `Remove them or use security: 'standard'.`,
    );
  }

  config.securityHeaders = true;
  config.csrf = true;
  config.bruteForceProtection = true;
  config.cspReportOnly = false;
  config.supplyChain = 'strict';
  if (config.rateLimit === undefined) {
    // Mutations-only by default under strict — brute-force endpoints already
    // have their own protection; this covers other state-changing routes
    // without throttling page views.
    config.rateLimit = { maxTokens: 60, refillRate: 5, methods: ['POST', 'PUT', 'PATCH', 'DELETE'] };
  }
}

export function defineConfig(config: UserConfig): UserConfig {
  return config;
}

/**
 * Error text for a `framework` value other than 'react'. Vue/Solid/Svelte
 * adapters and the PSX `'pledge'` mode were removed in 0.3 (React only).
 */
export function frameworkMigrationMessage(framework: string): string {
  if (framework === 'pledge') {
    return 'config.framework "pledge" (React + Rust backend via .psx/.ps) was removed in PledgeJS 0.3. ' +
      'Set framework: \'react\' (or delete the key) and move Rust code behind an HTTP service or WASM — ' +
      'PledgeJS has no replacement for PSX. Apps that need it can stay on 0.2.x.';
  }
  if (framework === 'vue' || framework === 'solid' || framework === 'svelte') {
    return `config.framework "${framework}" is no longer supported: PledgeJS 0.3 renders with React only. ` +
      'Stay on pledgestack 0.2.x, or port the app to React and set framework: \'react\' (or delete the key).';
  }
  return `config.framework must be 'react' (got: "${framework}"). PledgeJS renders with React only.`;
}

/** Every setting. Typed as complete: a setting added to PledgeConfig must be added here. */
const CONFIG_KEYS: Record<keyof PledgeConfig, true> = {
  rootDir: true, appDir: true, publicDir: true, outDir: true, defaultRuntime: true, framework: true, render: true,
  rsc: true, tailwind: true, output: true, middlewarePath: true, plugins: true, pledgepack: true, mdx: true,
  alias: true, bundler: true, siteUrl: true, allowedHosts: true, i18n: true, trailingSlash: true, redirects: true, aiCrawlers: true, llms: true,
  indexable: true, feed: true, security: true, session: true, securityHeaders: true, hydration: true,
  isolationHeaders: true, csrf: true, ppr: true, botDetection: true, rateLimit: true, actionAudit: true,
  bruteForceProtection: true, trustedProxies: true, supplyChain: true, cdn: true, geoRestriction: true, cors: true,
  csp: true, cspReportOnly: true, allowedRedirects: true, authPaths: true, maskForbidden: true, compression: true,
  envSchema: true, capabilities: true, jsBudgets: true, egress: true, ssrf: true, onionLocation: true, onion: true,
  tripwires: true, publishAttestation: true, logging: true, sandbox: true, instances: true, unsafe: true,
};

export function knownConfigKeys(): string[] {
  return Object.keys(CONFIG_KEYS);
}

/** Settings in the config file that PledgeJS does not have: a typo there silently does nothing. */
export function unknownConfigKeys(config: object): string[] {
  return Object.keys(config).filter((key) => !Object.hasOwn(CONFIG_KEYS, key));
}

/**
 * Validates a resolved PledgeConfig and returns an array of error messages.
 * Returns an empty array if the config is valid.
 */
export function validateConfig(config: PledgeConfig): string[] {
  const errors: string[] = [];

  // Required string fields
  if (!config.rootDir || typeof config.rootDir !== 'string') {
    errors.push('config.rootDir must be a non-empty string');
  }
  if (!config.appDir || typeof config.appDir !== 'string') {
    errors.push('config.appDir must be a non-empty string (default: "app")');
  }
  if (!config.publicDir || typeof config.publicDir !== 'string') {
    errors.push('config.publicDir must be a non-empty string (default: "public")');
  }
  if (!config.outDir || typeof config.outDir !== 'string') {
    errors.push('config.outDir must be a non-empty string (default: ".pledge")');
  }

  // Enum fields
  const validRuntimes: Runtime[] = ['node', 'edge'];
  if (!validRuntimes.includes(config.defaultRuntime)) {
    errors.push(`config.defaultRuntime must be one of: ${validRuntimes.join(', ')} (got: "${config.defaultRuntime}")`);
  }

  const validOutputs: OutputMode[] = ['standalone', 'export'];
  if (!validOutputs.includes(config.output)) {
    errors.push(`config.output must be one of: ${validOutputs.join(', ')} (got: "${config.output}")`);
  }

  if (config.framework !== undefined) {
    const framework = config.framework as string;
    if (framework !== 'react') {
      errors.push(frameworkMigrationMessage(framework));
    }
  }
  if ((config as unknown as Record<string, unknown>).cargo !== undefined) {
    errors.push(
      'config.cargo was removed in PledgeJS 0.3 together with PSX (.psx/.ps) and the Rust backend mode. ' +
      'Delete the `cargo` key; move Rust code behind an HTTP service or compile it to WASM.',
    );
  }

  if (config.bundler) {
    const validBundlers = ['pledgepack', 'vite'];
    if (!validBundlers.includes(config.bundler)) {
      errors.push(`config.bundler must be one of: ${validBundlers.join(', ')} (got: "${config.bundler}")`);
    }
  }

  if (config.security !== undefined && !['standard', 'strict'].includes(config.security)) {
    errors.push(`config.security must be 'standard' or 'strict' (got: "${config.security}")`);
  }

  if (config.render !== undefined && config.render !== 'react' && config.render !== 'html') {
    errors.push(`config.render must be 'react' or 'html' (got: "${String(config.render)}")`);
  }
  if (config.render === 'html') {
    if (config.rsc === true) errors.push("config.render 'html' renders pages without React Server Components: remove rsc: true (or use render: 'react')");
    if (config.ppr === true) errors.push("config.ppr is not supported with render: 'html' yet: remove ppr: true");
    if (config.hydration === 'full') errors.push("config.hydration 'full' hydrates whole pages with React, which render: 'html' pages are not: use 'islands' (sprouts only) or 'none'");
  }

  // Boolean fields
  if (typeof config.rsc !== 'boolean') {
    errors.push('config.rsc must be a boolean');
  }
  if (typeof config.tailwind !== 'boolean') {
    errors.push('config.tailwind must be a boolean');
  }
  if (typeof config.securityHeaders !== 'boolean') {
    errors.push('config.securityHeaders must be a boolean');
  }

  // Optional typed fields
  if (config.ppr !== undefined && typeof config.ppr !== 'boolean') {
    errors.push('config.ppr must be a boolean if provided');
  }
  if (config.botDetection !== undefined && typeof config.botDetection !== 'boolean') {
    errors.push('config.botDetection must be a boolean if provided');
  }
  if (config.bruteForceProtection !== undefined && typeof config.bruteForceProtection !== 'boolean') {
    errors.push('config.bruteForceProtection must be a boolean if provided');
  }

  // Rate limit config
  if (config.rateLimit !== undefined) {
    if (typeof config.rateLimit === 'object') {
      if (config.rateLimit.maxTokens !== undefined && (typeof config.rateLimit.maxTokens !== 'number' || config.rateLimit.maxTokens <= 0)) {
        errors.push('config.rateLimit.maxTokens must be a positive number');
      }
      if (config.rateLimit.refillRate !== undefined && (typeof config.rateLimit.refillRate !== 'number' || config.rateLimit.refillRate <= 0)) {
        errors.push('config.rateLimit.refillRate must be a positive number');
      }
      const store = config.rateLimit.store as { hit?: unknown } | undefined;
      if (store !== undefined && (typeof store !== 'object' || store === null || typeof store.hit !== 'function')) {
        errors.push('config.rateLimit.store must be an object with a hit(key, maxTokens, refillRate) method');
      }
    } else if (typeof config.rateLimit !== 'boolean') {
      errors.push('config.rateLimit must be a boolean or an object with maxTokens/refillRate');
    }
  }

  // Trusted proxies must be an array of IP/CIDR strings
  if (config.trustedProxies !== undefined) {
    if (!Array.isArray(config.trustedProxies)) {
      errors.push('config.trustedProxies must be an array of IP or CIDR strings');
    } else {
      for (const proxy of config.trustedProxies) {
        if (typeof proxy !== 'string' || proxy.length === 0) {
          errors.push('config.trustedProxies entries must be non-empty strings');
          break;
        }
      }
    }
  }

  if (config.geoRestriction !== undefined) {
    const geo = config.geoRestriction as Partial<GeoRestrictionSettings> | null;
    if (typeof geo !== 'object' || geo === null || !['block', 'allow'].includes(geo.mode as string)) {
      errors.push("config.geoRestriction.mode must be 'block' or 'allow'");
    } else if (!Array.isArray(geo.countries) || geo.countries.length === 0 || !geo.countries.every((c) => typeof c === 'string' && /^[A-Za-z][A-Za-z0-9]$/.test(c))) {
      errors.push("config.geoRestriction.countries must list ISO country codes of two letters, such as ['FR', 'BE']");
    }
    if (geo && geo.countryHeader !== undefined && (typeof geo.countryHeader !== 'string' || !/^[\w-]+$/.test(geo.countryHeader))) {
      errors.push('config.geoRestriction.countryHeader must be a header name');
    }
  }

  if (config.middlewarePath !== undefined) {
    const file = config.middlewarePath as unknown;
    if (typeof file !== 'string' || !/\.(ts|js|mjs)$/.test(file) || /^([\\/]|[A-Za-z]:)/.test(file) || file.split(/[\\/]/).includes('..')) {
      errors.push("config.middlewarePath must be a .ts, .js or .mjs file inside the project, relative to its root, such as 'server/guard.ts'");
    }
  }

  // Supply-chain mode
  if (config.supplyChain !== undefined && !['off', 'warn', 'strict'].includes(config.supplyChain)) {
    errors.push(`config.supplyChain must be one of: off, warn, strict (got: "${config.supplyChain}")`);
  }

  // Newer security options
  if (config.cspReportOnly !== undefined && typeof config.cspReportOnly !== 'boolean') {
    errors.push('config.cspReportOnly must be a boolean if provided');
  }
  if (config.maskForbidden !== undefined && typeof config.maskForbidden !== 'boolean') {
    errors.push('config.maskForbidden must be a boolean if provided');
  }
  if (config.compression !== undefined && typeof config.compression !== 'boolean') {
    errors.push('config.compression must be a boolean if provided');
  }
  for (const [field, value] of [['allowedRedirects', config.allowedRedirects], ['authPaths', config.authPaths]] as const) {
    if (value !== undefined) {
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || v.length === 0)) {
        errors.push(`config.${field} must be an array of non-empty strings`);
      }
    }
  }

  if (config.allowedHosts !== undefined && (!Array.isArray(config.allowedHosts)
    || config.allowedHosts.some((h) => typeof h !== 'string' || !/^(?:\*|(?:\*\.)?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?)$/i.test(h)))) {
    errors.push("config.allowedHosts must be an array of host names without scheme or port, e.g. ['shop.example.com', '*.example.org']");
  }

  // Alias must be a record of strings
  if (config.alias) {
    if (typeof config.alias !== 'object') {
      errors.push('config.alias must be a Record<string, string>');
    } else {
      for (const [key, value] of Object.entries(config.alias)) {
        if (typeof value !== 'string') {
          errors.push(`config.alias["${key}"] must be a string`);
        }
      }
    }
  }

  // Plugins must be an array
  if (config.plugins) {
    if (!Array.isArray(config.plugins)) {
      errors.push('config.plugins must be an array');
    } else {
      for (let i = 0; i < config.plugins.length; i++) {
        const plugin = config.plugins[i];
        if (!plugin || typeof plugin !== 'object') {
          errors.push(`config.plugins[${i}] must be a PledgePlugin object`);
        } else if (typeof plugin.name !== 'string') {
          errors.push(`config.plugins[${i}].name must be a string`);
        }
      }
    }
  }

  if (config.redirects !== undefined) errors.push(...checkRedirects(config.redirects));
  if (config.aiCrawlers !== undefined && !['allow', 'no-training', 'block'].includes(config.aiCrawlers)) {
    errors.push(`config.aiCrawlers must be 'allow', 'no-training' or 'block' (got: ${JSON.stringify(config.aiCrawlers)})`);
  }
  if (config.indexable !== undefined && typeof config.indexable !== 'boolean') {
    errors.push('config.indexable must be a boolean if provided');
  }

  // Site URL must be a valid URL if provided
  if (config.siteUrl) {
    try {
      new URL(config.siteUrl);
    } catch {
      errors.push(`config.siteUrl must be a valid URL (got: "${config.siteUrl}")`);
    }
  }

  return errors;
}

/**
 * Validates required environment variables at startup. Throws with a clear
 * message listing all missing/invalid variables so a misconfigured deploy
 * fails fast at boot rather than producing cryptic runtime errors.
 *
 * @param schema Map of env var name → { required, validator }
 * @param env The environment to read from (default: process.env)
 */
export interface EnvVarSchema {
  required?: boolean;
  /** Returns an error message string if invalid, undefined if valid. */
  validator?: (value: string) => string | undefined;
}

export function validateEnv(
  schema: Record<string, EnvVarSchema>,
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {},
): string[] {
  const errors: string[] = [];
  for (const [name, spec] of Object.entries(schema)) {
    const value = env[name];
    if (value === undefined || value === '') {
      if (spec.required) {
        errors.push(`Missing required environment variable: ${name}`);
      }
      continue;
    }
    if (spec.validator) {
      const err = spec.validator(value);
      if (err) errors.push(`${name}: ${err}`);
    }
  }
  return errors;
}

/**
 * Asserts that all required env vars are present and valid. Throws an
 * aggregated error if any validation fails — call at the top of server start.
 */
export function assertEnv(
  schema: Record<string, EnvVarSchema>,
  env?: Record<string, string | undefined>,
): void {
  const errors = validateEnv(schema, env);
  if (errors.length > 0) {
    throw new Error(
      `Environment validation failed:\n  - ${errors.join('\n  - ')}\n` +
        'Set the missing variables in your environment or .env file.',
    );
  }
}
