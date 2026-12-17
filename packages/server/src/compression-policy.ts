/**
 * When a response may be compressed without a BREACH-style leak.
 *
 * BREACH needs three things at once: a secret in the body, attacker-chosen
 * text reflected next to it, and an attacker who makes the victim's browser
 * send many requests and watches their sizes. PledgeStack removes the first
 * two for its own secrets and the third for everything else:
 *
 * - CSRF tokens are rendered masked (`maskCsrfToken`): fresh bytes on every
 *   response, so lengths reveal nothing about them.
 * - A request the browser marks `Sec-Fetch-Site: same-origin` or `none` (a
 *   typed URL, a bookmark) was not started by another site: no attacker page
 *   can repeat it, so it is always compressed.
 * - A request without cookies carries no ambient credentials: whatever its
 *   response holds (a freshly minted token included) is new each time.
 *
 * What stays uncompressed: a cookie-bearing request that another site (or an
 * old browser that sends no fetch metadata) started, whose response sets a
 * credential cookie. That is the moment an app may render a user secret the
 * framework cannot mask.
 */

/** Framework marker cookies that are not user credentials (action token, CSRF header token). */
const MARKER_COOKIE = /^(?:__Host-)?pledge_(?:at|ct)=/;

export function mayCompress(
  requestHeaders: Record<string, string | string[] | undefined>,
  setCookies: readonly string[] | undefined,
): boolean {
  const site = requestHeaders['sec-fetch-site'];
  if (site === 'same-origin' || site === 'none') return true;
  if (!requestHeaders['cookie']) return true;
  return !(setCookies ?? []).some((c) => !MARKER_COOKIE.test(c));
}
