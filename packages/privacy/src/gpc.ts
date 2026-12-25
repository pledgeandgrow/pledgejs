/**
 * Global Privacy Control (GPC), https://globalprivacycontrol.org.
 *
 * A browser with GPC on sends `Sec-GPC: 1` with every request and sets
 * `navigator.globalPrivacyControl`. Under the CCPA/CPRA (and the Colorado
 * and Connecticut privacy acts) it is a valid opt-out of the sale or
 * sharing of personal data; under the GDPR it is a clear refusal of
 * consent for tracking.
 *
 * PledgeStack honours it by default: `ConsentManager.hasConsent()` answers
 * false for analytics and marketing when the signal is present, and
 * `gpcWellKnown()` is the `/.well-known/gpc.json` file that tells browsers
 * and auditors the site does so.
 */

import { rawRequest } from 'pledgestack-shared';
import type { PledgeRequest } from 'pledgestack-shared';

export const GPC_HEADER = 'sec-gpc';
export const GPC_WELL_KNOWN_PATH = '/.well-known/gpc.json';

/** True when the request carries `Sec-GPC: 1`. Any other value is not the signal (the spec defines only `1`). */
export function hasGpcSignal(req: Pick<PledgeRequest, 'headers'> | { headers: Headers | Record<string, string | string[] | undefined> }): boolean {
  const h = rawRequest(req).headers as unknown;
  let value: unknown;
  if (h && typeof (h as Headers).get === 'function') value = (h as Headers).get(GPC_HEADER);
  else if (h && typeof h === 'object') {
    for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
      if (k.toLowerCase() === GPC_HEADER) { value = Array.isArray(v) ? v[0] : v; break; }
    }
  }
  return typeof value === 'string' && value.trim() === '1';
}

/** Body of `/.well-known/gpc.json` (GPC spec §4): states that the site honours the signal. */
export function gpcWellKnown(options: { lastUpdate?: string | Date } = {}): { gpc: true; lastUpdate: string } {
  const d = options.lastUpdate instanceof Date ? options.lastUpdate : options.lastUpdate ? new Date(options.lastUpdate) : new Date();
  if (Number.isNaN(d.getTime())) throw new Error('gpcWellKnown: lastUpdate is not a date');
  return { gpc: true, lastUpdate: d.toISOString().slice(0, 10) };
}

/** A `Response` for `GET /.well-known/gpc.json`: `export const GET = () => gpcWellKnownResponse()`. */
export function gpcWellKnownResponse(options: { lastUpdate?: string | Date } = {}): Response {
  return new Response(JSON.stringify(gpcWellKnown(options)), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=86400' },
  });
}

/**
 * Browser side: true when the user's browser has GPC on. Use it to skip
 * loading anything that tracks, before any request is made.
 */
export function browserHasGpc(nav: { globalPrivacyControl?: unknown } | undefined = (globalThis as { navigator?: { globalPrivacyControl?: unknown } }).navigator): boolean {
  return nav?.globalPrivacyControl === true || nav?.globalPrivacyControl === '1';
}
