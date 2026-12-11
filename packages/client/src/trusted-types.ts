/**
 * The framework's Trusted Types policy (ROADMAP goal 38, CONTRACT §6).
 *
 * The default CSP sends `require-trusted-types-for 'script'` and
 * `trusted-types pledge`: every DOM XSS sink (innerHTML, DOMParser,
 * script.src, eval) then accepts only values minted by the policy named
 * `pledge`. This module creates that policy once and keeps the reference
 * private to the framework; the CSP forbids a second policy with the same
 * name, so application code cannot mint `pledge` values itself.
 *
 * Only framework call sites use `trustedHtml` — each one either feeds an
 * inert parser (DOMParser) or markup already scrubbed by
 * `sanitizeNavigationMarkup`. Application code that needs HTML builds a
 * `SafeHtml` with the `html` tagged template (pledgestack-shared), which
 * escapes every interpolation.
 */

interface TrustedTypePolicyLike {
  createHTML(input: string): unknown;
  createScriptURL(input: string): unknown;
}
interface TrustedTypesFactory {
  createPolicy(name: string, rules: { createHTML?: (s: string) => string; createScriptURL?: (s: string) => string }): TrustedTypePolicyLike;
}

export const PLEDGE_TRUSTED_TYPES_POLICY = 'pledge';

let policy: TrustedTypePolicyLike | null | undefined;

function factory(): TrustedTypesFactory | undefined {
  return (globalThis as { trustedTypes?: TrustedTypesFactory }).trustedTypes;
}

function getPolicy(): TrustedTypePolicyLike | null {
  if (policy !== undefined) return policy;
  const tt = factory();
  if (!tt) return (policy = null);
  try {
    policy = tt.createPolicy(PLEDGE_TRUSTED_TYPES_POLICY, {
      createHTML: (s: string) => s,
      // Script URLs: same-origin only. The framework loads its own chunks.
      createScriptURL: (s: string) => {
        const u = new URL(s, (globalThis as { location?: { href: string } }).location?.href ?? 'http://localhost/');
        const origin = (globalThis as { location?: { origin: string } }).location?.origin;
        if (origin && u.origin !== origin) throw new TypeError(`pledge Trusted Types policy refused cross-origin script URL ${u.origin}`);
        return u.href;
      },
    });
  } catch {
    // The policy already exists (a second copy of this module, e.g. after
    // HMR) or the CSP does not list it. Fall back to plain strings: with
    // enforcement on, the sink will throw — which is the safe outcome.
    policy = null;
  }
  return policy;
}

/**
 * @internal Framework-only. Wraps markup for an HTML sink. Callers must pass
 * markup that is inert (parser input) or already sanitized.
 */
export function trustedHtml(markup: string): string {
  const p = getPolicy();
  return p ? (p.createHTML(markup) as string) : markup;
}

/** @internal Framework-only. Same-origin script URL for `script.src`. */
export function trustedScriptUrl(url: string): string {
  const p = getPolicy();
  return p ? (p.createScriptURL(url) as string) : url;
}

/** Removes every child without touching an HTML sink (`innerHTML = ''` is one). */
export function clearChildren(el: Element): void {
  if (typeof el.replaceChildren === 'function') el.replaceChildren();
  else while (el.firstChild) el.removeChild(el.firstChild);
}

/** @internal test hook */
export function __resetTrustedTypesPolicyForTests(): void {
  policy = undefined;
}
