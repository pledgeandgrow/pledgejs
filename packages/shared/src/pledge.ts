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
/** Cookie holding the double-submit CSRF token (pledgestack-auth `csrfCookie`). */
export const FORM_CSRF_COOKIE = '__pledge_csrf';
