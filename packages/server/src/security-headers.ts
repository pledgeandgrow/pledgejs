/**
 * Security headers middleware — auto-applies security headers to all responses.
 *
 * When config.securityHeaders is true (default), the following headers are
 * automatically applied to every HTTP response:
 * - X-Content-Type-Options: nosniff
 * - X-Frame-Options: DENY
 * - X-XSS-Protection: 0 (the old browser filter was itself a hole)
 * - Referrer-Policy: no-referrer
 * - X-DNS-Prefetch-Control: off
 * - Strict-Transport-Security: max-age=31536000; includeSubDomains (HTTPS only)
 * - Permissions-Policy: restrictive default
 * - Cross-Origin-Opener-Policy: same-origin-allow-popups
 * - Cross-Origin-Resource-Policy: same-origin
 * - Origin-Agent-Cluster: ?1
 * - X-Permitted-Cross-Domain-Policies: none
 * - Content-Security-Policy: nonce-based strict policy when the handler
 *   stamped a per-request nonce on the response's scripts; otherwise a
 *   restrictive unsafe-inline fallback (used for ISR-cached HTML, whose
 *   markup is shared across requests and cannot carry a per-request nonce).
 *
 * Users can override these via middleware headers or config.plugins.
 */

import { validateOnionLocation, type PledgeConfig } from 'pledgestack-shared';

export { validateOnionLocation };

/** Default security headers applied to all responses */
export const DEFAULT_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  // Explicitly 0 — the legacy XSS auditor was removed from Chrome and its
  // "block" mode introduced more XSS vectors than it stopped. Modern
  // protection is the CSP below; the header is still sent to disable the
  // auditor in browsers old enough to ship it.
  'X-XSS-Protection': '0',
  // ROADMAP goal 57 (privacy by default): no URL, path or origin leaks to
  // other sites through the Referer header.
  'Referrer-Policy': 'no-referrer',
  'X-DNS-Prefetch-Control': 'off',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), browsing-topics=()',
  // same-origin-allow-popups (not bare same-origin) so OAuth-style popup
  // flows (window.open to an IdP that postMessages back) keep working while
  // cross-origin window.opener access is still severed.
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  // CORP same-origin blocks cross-site embedding of responses. API routes
  // with a permissive CORS config override this to cross-origin in the
  // handler, where the route's intent is known.
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Origin-Agent-Cluster': '?1',
  'X-Permitted-Cross-Domain-Policies': 'none',
};

/**
 * ROADMAP-2 goal 145: the default headers with `config.isolationHeaders`
 * applied — COOP, CORP, Permissions-Policy, and COEP (`credentialless` under
 * `security: 'strict'`, otherwise only when configured). `false` drops a header.
 */
export function isolationDefaults(config: Pick<PledgeConfig, 'isolationHeaders' | 'security'>): Record<string, string> {
  const out: Record<string, string> = { ...DEFAULT_SECURITY_HEADERS };
  const iso = config.isolationHeaders ?? {};
  const set = (name: string, v: string | false | undefined) => {
    if (v === false) delete out[name];
    else if (v !== undefined) out[name] = v;
  };
  set('Cross-Origin-Opener-Policy', iso.coop);
  set('Cross-Origin-Resource-Policy', iso.corp);
  set('Permissions-Policy', iso.permissionsPolicy);
  set('Cross-Origin-Embedder-Policy', iso.coep ?? (config.security === 'strict' ? 'credentialless' : undefined));
  return out;
}

/**
 * ROADMAP goal 57: response headers that fingerprint the server, framework
 * or runtime version. Removed from every response — including when the
 * default security headers are switched off — so nothing advertises which
 * stack (and which exploitable version) is answering.
 */
export const IDENTIFYING_HEADERS: readonly string[] = [
  'x-powered-by',
  'server',
  'x-aspnet-version',
  'x-aspnetmvc-version',
  'x-runtime',
  'x-generator',
  'x-version',
  'x-framework',
];

/** True for a header name that identifies the server/framework (goal 57). */
export function isIdentifyingHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return IDENTIFYING_HEADERS.includes(lower) || lower.startsWith('x-pledgestack-');
}

/** Returns a copy of `headers` without server/framework/version headers. */
export function stripIdentifyingHeaders<T extends Record<string, string | string[]>>(headers: T): T {
  const out = { ...headers };
  for (const key of Object.keys(out)) {
    if (isIdentifyingHeader(key)) delete out[key];
  }
  return out;
}

/**
 * The `Onion-Location` header value for a request path (ROADMAP goal 62):
 * Tor Browser offers the onion service for the same page. Only sent on
 * HTML responses served over HTTPS (Tor Browser ignores it otherwise).
 */
export function onionLocationHeader(onionLocation: string, pathAndQuery: string): string {
  const base = validateOnionLocation(onionLocation).replace(/\/$/, '');
  const path = pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;
  return base + path;
}

/** HSTS header — only applied on HTTPS */
export const HSTS_HEADER = 'Strict-Transport-Security: max-age=31536000; includeSubDomains; preload';

export interface SecurityHeaderOptions {
  /**
   * Per-request CSP nonce. When present (and no user/config CSP), the
   * emitted policy uses `script-src 'self' 'nonce-<value>' 'strict-dynamic'`
   * — no 'unsafe-inline' — because the handler stamps the same nonce on
   * every executable <script> tag in the response.
   */
  cspNonce?: string;
  /**
   * Extra origins appended to script-src — e.g. the bundler dev-server
   * origin in dev mode, whose generated client script imports modules
   * cross-origin (different port).
   */
  scriptSrc?: string[];
  /**
   * Extra origins appended to connect-src — e.g. the bundler dev-server
   * HTTP + WebSocket origins for HMR.
   */
  connectSrc?: string[];
  /**
   * Allow 'unsafe-eval' in script-src. Needed in dev only — some bundler
   * dev pipelines evaluate transformed modules.
   */
  allowEval?: boolean;
  /**
   * CSP `script-src` hash sources (`'sha256-…'`) covering the response's
   * inline <script> bodies. Used when a per-request nonce is impossible —
   * ISR-cached and prerendered HTML is frozen, so hashes are the strict
   * alternative to 'unsafe-inline'. Computed from the final response body.
   */
  scriptHashes?: string[];
  /**
   * Hash sources from the PledgePack manifest (`csp.script_hashes`,
   * CONTRACT §5/§6) for build-time inline scripts. Added to script-src in
   * both the nonce and the hash policy.
   */
  manifestScriptHashes?: string[];
  /**
   * Hash sources from the manifest's `csp.style_hashes`. Under
   * `security: 'strict'` they replace `'unsafe-inline'` for <style>
   * elements (`style-src-elem`); style attributes keep 'unsafe-inline'
   * through `style-src-attr` because React emits them.
   */
  styleHashes?: string[];
  /**
   * Trusted Types policy names (CONTRACT §6, ROADMAP goal 38). Defaults to
   * `['pledge']`; `false` drops `require-trusted-types-for` (only via
   * `unsafe.trustedTypes: false`).
   */
  trustedTypesPolicies?: string[] | false;
  /**
   * Emit the policy as Content-Security-Policy-Report-Only — the browser
   * reports violations without blocking. Used by config.cspReportOnly to
   * trial strict CSP before enforcing it.
   */
  reportOnly?: boolean;
  /**
   * report-uri target for violation reports (default: the built-in
   * /__pledge__/csp-report collector endpoint).
   */
  reportUri?: string;
  /**
   * Request path (+ query) — used for the `Onion-Location` header when
   * `config.onionLocation` is set (ROADMAP goal 62).
   */
  requestPath?: string;
}

/**
 * Applies security headers to a response headers object.
 * Does not override headers that are already set (user/middleware takes precedence).
 */
/** Whether search engines must not list this deployment (`indexable` in the config). */
export function isKeptOutOfSearch(config: Pick<PledgeConfig, 'indexable'>, env: Record<string, string | undefined> = typeof process === 'undefined' ? {} : process.env): boolean {
  if (config.indexable !== undefined) return !config.indexable;
  return env.PLEDGE_NOINDEX === '1' || env.VERCEL_ENV === 'preview' || (env.NETLIFY === 'true' && (env.CONTEXT === 'deploy-preview' || env.CONTEXT === 'branch-deploy'));
}

export function applySecurityHeaders(
  headers: Record<string, string>,
  config: PledgeConfig,
  isHttps = false,
  options: SecurityHeaderOptions = {},
): Record<string, string> {
  // Identifying headers go regardless of the securityHeaders switch.
  const result = stripIdentifyingHeaders(headers);

  // A preview is a copy of the site: listed, it competes with the real one.
  if (isKeptOutOfSearch(config)) result['X-Robots-Tag'] = 'noindex';

  // Skip if security headers are disabled in config
  if (config.securityHeaders === false) {
    return result;
  }

  // HTTP header names are case-insensitive, and route handlers hand us
  // lowercased names (Headers#entries()). An exact-case `in` check missed
  // e.g. `x-frame-options` / `content-security-policy`, so the framework
  // default was added alongside (and overrode) the route's own value.
  const has = (name: string): boolean => {
    const lower = name.toLowerCase();
    return Object.keys(result).some((k) => k.toLowerCase() === lower);
  };

  // Apply default security headers (don't override existing ones), with the
  // isolation headers adjusted by config.isolationHeaders (goal 145).
  for (const [key, value] of Object.entries(isolationDefaults(config))) {
    if (!has(key)) {
      result[key] = value;
    }
  }

  // ROADMAP goal 62: advertise the onion service on HTML pages over HTTPS.
  if (config.onionLocation && isHttps && options.requestPath !== undefined && !has('Onion-Location')) {
    const ct = Object.entries(result).find(([k]) => k.toLowerCase() === 'content-type')?.[1];
    if (typeof ct === 'string' && ct.includes('text/html')) {
      result['Onion-Location'] = onionLocationHeader(config.onionLocation, options.requestPath);
    }
  }

  // Apply HSTS only on HTTPS
  if (isHttps && !has('Strict-Transport-Security')) {
    result['Strict-Transport-Security'] = HSTS_HEADER.split(': ')[1];
  }

  // Apply CSP header if not already set and config has CSP directives
  const cspHeaderName = options.reportOnly
    ? 'Content-Security-Policy-Report-Only'
    : 'Content-Security-Policy';
  if (!has(cspHeaderName) && !has('Content-Security-Policy')) {
    // Violation reports go to the built-in collector endpoint so developers
    // can see what a policy would break — no external service needed. Both
    // mechanisms are emitted: report-uri for older browsers, report-to
    // (with its Reporting-Endpoints declaration) for the modern API.
    const reportUri = options.reportUri ?? '/__pledge__/csp-report';
    const reportDirective = `report-uri ${reportUri}; report-to csp-endpoint`;
    if (!has('Reporting-Endpoints')) {
      result['Reporting-Endpoints'] = `csp-endpoint="${reportUri}"`;
    }
    const cspConfig = config.csp;
    // Baseline directives shared by both generated policies. base-uri 'none'
    // matters specifically because the framework emits relative script srcs —
    // an injected <base href> would otherwise retarget them cross-origin.
    // Trusted Types (ROADMAP goal 38): DOM XSS sinks (innerHTML, DOMParser,
    // script src, eval) accept only values minted by a named policy. The
    // framework's client runtime owns the 'pledge' policy; pledgepack's HMR
    // client owns 'pledge#hmr' in dev.
    const ttPolicies = options.trustedTypesPolicies === false || config.unsafe?.trustedTypes === false
      ? null
      : (options.trustedTypesPolicies ?? ['pledge']).filter((n) => /^[A-Za-z0-9\-#=_/@.%]+$/.test(n));
    const trustedTypes = ttPolicies
      ? [
          `trusted-types ${[...ttPolicies, ...(ttPolicies.includes('pledge#hmr') ? ["'allow-duplicates'"] : [])].join(' ') || "'none'"}`,
          "require-trusted-types-for 'script'",
        ]
      : [];
    const manifestScripts = options.manifestScriptHashes ?? [];
    const strictStyles = config.security === 'strict' && (options.styleHashes?.length ?? 0) > 0;
    const styleDirectives = strictStyles
      ? [`style-src-elem 'self' ${options.styleHashes!.join(' ')}`, "style-src-attr 'unsafe-inline'"]
      : [`style-src 'self' 'unsafe-inline'`];
    const baseline = [
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "worker-src 'self'",
      "manifest-src 'self'",
      // upgrade-insecure-requests only on HTTPS deployments — on plain-HTTP
      // dev it would force-upgrade the page's own subresources to https.
      ...(isHttps ? ['upgrade-insecure-requests'] : []),
    ];
    if (cspConfig) {
      const directives = Object.entries(cspConfig)
        .map(([key, value]) => `${key} ${value}`)
        .join('; ');
      result[cspHeaderName] = directives;
    } else if (options.cspNonce) {
      // Strict nonce-based policy — the handler stamps this nonce on every
      // executable <script> tag it emits, so inline injection is blocked
      // without 'unsafe-inline'. style-src keeps 'unsafe-inline' because
      // framework output (React style attributes, injected <style> tags)
      // legitimately needs it and style injection is far lower risk.
      const scriptSrc = ["'self'", `'nonce-${options.cspNonce}'`, "'strict-dynamic'", ...manifestScripts];
      if (options.allowEval) scriptSrc.push("'unsafe-eval'");
      if (options.scriptSrc) scriptSrc.push(...options.scriptSrc);
      const connectSrc = ["'self'", ...(options.connectSrc ?? [])];
      result[cspHeaderName] = [
        "default-src 'self'",
        `script-src ${scriptSrc.join(' ')}`,
        ...styleDirectives,
        // ROADMAP goal 56: no third-party requests by default — images and
        // fonts are self-hosted (pledgestack-image / pledgestack-font).
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        `connect-src ${connectSrc.join(' ')}`,
        ...baseline,
        ...trustedTypes,
        reportDirective,
      ].join('; ') + ';';
    } else {
      // Hash-based policy for responses that can't carry a nonce —
      // ISR-cached HTML is shared across requests, so a frozen nonce would
      // never match, but the inline scripts' bytes are frozen too, making
      // 'sha256-…' sources exact and stable. 'unsafe-inline' survives only
      // as the last resort when no hashes were computed (non-HTML bodies,
      // streaming paths that don't expose the payload).
      // An empty hash list is a computed answer (the page has no inline
      // scripts), not a missing one: it must not open 'unsafe-inline'.
      const hashes = [...(options.scriptHashes ?? []), ...manifestScripts];
      const hashesComputed = options.scriptHashes !== undefined || manifestScripts.length > 0;
      const scriptSrc = hashesComputed ? ["'self'", ...hashes] : ["'self'", "'unsafe-inline'"];
      // Same extras as the nonce branch (dev HMR needs eval and its socket).
      if (options.allowEval) scriptSrc.push("'unsafe-eval'");
      if (options.scriptSrc) scriptSrc.push(...options.scriptSrc);
      const connectSrc = ["'self'", ...(options.connectSrc ?? [])];
      result[cspHeaderName] = [
        "default-src 'self'",
        `script-src ${scriptSrc.join(' ')}`,
        ...styleDirectives,
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        `connect-src ${connectSrc.join(' ')}`,
        ...baseline,
        ...trustedTypes,
        reportDirective,
      ].join('; ') + ';';
    }
  }

  return result;
}
