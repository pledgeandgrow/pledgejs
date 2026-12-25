/**
 * Framework-agnostic SPA navigation core (no React dependency).
 *
 * PledgeStack client navigation is an HTML-fetch model: navigate() fetches the
 * target page from the server, extracts the `#__pledge_root__` content and the
 * `window.__PLEDGE_ROUTE__` payload it carries, and hands both to the
 * `onRoute` hook (React swaps + re-binds islands). The history, prefetch,
 * scroll-restoration, and race-handling logic is implemented here.
 */

import type { RouteChainData } from './route-chain';
import { trustedHtml } from './trusted-types';
import { extractRouteData as extractPageRouteData } from 'pledgestack-shared';

/** Route data emitted by SSR into `window.__PLEDGE_ROUTE__`. */
export type NavigationRouteData = RouteChainData;

export interface NavigateOptions {
  scroll?: boolean;
  replace?: boolean;
}

export interface NavigationTarget {
  url: URL;
  external: boolean;
  safe: boolean;
  fetchPath: string;
}

/**
 * Classify a navigation target. Cross-origin targets can't be handled by
 * pushState (it throws SecurityError) or fetched as pages, so callers must do a
 * real browser navigation for them; non-http(s) schemes (javascript:, data:)
 * must never be navigated to at all.
 */
export function classifyNavigation(to: string, origin: string): NavigationTarget {
  let url: URL;
  try {
    url = new URL(to, origin);
  } catch {
    return { url: new URL(origin), external: true, safe: false, fetchPath: '/' };
  }
  const safe = url.protocol === 'http:' || url.protocol === 'https:';
  return { url, external: url.origin !== origin, safe, fetchPath: url.pathname + url.search };
}

/**
 * Prefetch cache. Bounded to avoid unbounded growth from a long-lived SPA
 * session: without a cap, every page a user ever navigates to stays in memory
 * forever.
 */
const PREFETCH_CACHE_MAX = 100;
/**
 * How long a prefetched page may be used for a navigation. A prefetch is a
 * snapshot: kept forever, a later visit to /cart swapped in the HTML from the
 * first hover, before the user added anything.
 */
const PREFETCH_TTL_MS = 30_000;
const prefetchedPages = new Map<string, { html: string; at: number }>();

/**
 * Clears the SPA page/prefetch cache. Useful after deploys (stale HTML from a
 * previous build should not be swapped in) and in tests.
 */
export function clearPageCache(): void {
  prefetchedPages.clear();
}

function rememberPrefetch(path: string, html: string): void {
  if (prefetchedPages.size >= PREFETCH_CACHE_MAX && !prefetchedPages.has(path)) {
    const oldest = prefetchedPages.keys().next().value;
    if (oldest !== undefined) prefetchedPages.delete(oldest);
  }
  prefetchedPages.set(path, { html, at: Date.now() });
}

/** A fresh prefetched copy of `path`, consumed: each prefetch serves one navigation. */
function takePrefetch(path: string): string | undefined {
  const hit = prefetchedPages.get(path);
  if (!hit) return undefined;
  prefetchedPages.delete(path);
  return Date.now() - hit.at <= PREFETCH_TTL_MS ? hit.html : undefined;
}

/**
 * Only a successful page at the requested path may be swapped in: an error
 * page (500, 404) or a redirect to a login page is left to a full
 * navigation, which shows the real response.
 */
function isSwappablePage(res: Response): boolean {
  return res.ok && !res.redirected;
}

export function prefetchPage(href: string, priority: 'high' | 'low' | 'auto' = 'auto'): void {
  // Only same-origin http(s) pages can be prefetched into the SPA page cache,
  // under the same key navigate() looks up (pathname + search): a relative
  // or absolute href was cached under its raw spelling and never used.
  if (typeof window === 'undefined') return;
  const target = classifyNavigation(href, window.location.origin);
  if (!target.safe || target.external) return;
  const path = target.fetchPath;
  const cached = prefetchedPages.get(path);
  if (cached && Date.now() - cached.at <= PREFETCH_TTL_MS) return;

  const fetchPriority = priority === 'high' ? 'high' : priority === 'low' ? 'low' : 'auto';

  // eslint-disable-next-line pledge/no-unsafe-fetch -- path is same-origin by construction (classifyNavigation gate above)
  fetch(path, {
    headers: { 'X-Pledge-Prefetch': '1' },
    priority: fetchPriority as RequestPriority,
  })
    .then(async (res) => (isSwappablePage(res) ? res.text() : null))
    .then((html) => {
      if (html === null) return;
      rememberPrefetch(path, html);
      prefetchRouteChunks(html);
    })
    .catch(() => {});
}

// ── Route chunk prefetch (ROADMAP-2 goal 111) ──────────────────────────────

export interface PrefetchBudget {
  /** Most chunks preloaded for one prefetched page (default 8). */
  perPage: number;
  /** Most chunks preloaded over the page's lifetime (default 48). */
  total: number;
}

const prefetchBudget: PrefetchBudget = { perPage: 8, total: 48 };
const preloadedChunks = new Set<string>();

/** Adjusts the chunk prefetch budget (e.g. from `pledge.config` `prefetch`). */
export function setPrefetchBudget(budget: Partial<PrefetchBudget>): void {
  if (budget.perPage !== undefined) prefetchBudget.perPage = Math.max(0, Math.floor(budget.perPage));
  if (budget.total !== undefined) prefetchBudget.total = Math.max(0, Math.floor(budget.total));
}

/** For tests: forget which chunks were preloaded. */
export function resetPrefetchedChunks(): void {
  preloadedChunks.clear();
}

/** The data-saver / slow-network signals that switch chunk prefetch off. */
function constrainedNetwork(): boolean {
  const c = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !!c && (c.saveData === true || /(^|-)2g$/.test(c.effectiveType ?? ''));
}

/**
 * The same-origin module chunks a page loads (its `modulepreload` links and
 * module scripts, as the server emitted them), in document order.
 */
export function routeChunksOf(html: string, origin: string): string[] {
  const out: string[] = [];
  const tagRe = /<(link|script)\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const attrs = m[2];
    const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
    const val = (name: string) => {
      const a = attr(name);
      return a ? (a[2] ?? a[3] ?? a[4] ?? '') : null;
    };
    const isLink = m[1].toLowerCase() === 'link';
    const url = isLink ? (val('rel')?.toLowerCase() === 'modulepreload' ? val('href') : null) : val('type') === 'module' ? val('src') : null;
    if (!url) continue;
    try {
      const u = new URL(url.replace(/&amp;/g, '&'), origin);
      if (u.origin !== origin || !/^https?:$/.test(u.protocol)) continue;
      const path = u.pathname + u.search;
      if (!out.includes(path)) out.push(path);
    } catch {
      /* not a URL */
    }
  }
  return out;
}

/**
 * Preloads the target route's chunks (goal 111) so the navigation that
 * follows doesn't wait on them. Bounded by the prefetch budget, skipped on
 * data-saver / 2g, never re-requests a chunk, and only same-origin URLs.
 */
export function prefetchRouteChunks(html: string): string[] {
  if (typeof document === 'undefined' || constrainedNetwork()) return [];
  const origin = window.location.origin;
  for (const el of Array.from(document.querySelectorAll('link[rel="modulepreload"][href], script[type="module"][src]'))) {
    const raw = el.getAttribute('href') ?? el.getAttribute('src');
    if (raw) {
      try {
        const u = new URL(raw, origin);
        preloadedChunks.add(u.pathname + u.search);
      } catch {
        /* ignore */
      }
    }
  }
  const nonce = (document.querySelector('script[nonce]') as HTMLScriptElement | null)?.nonce;
  const added: string[] = [];
  for (const chunk of routeChunksOf(html, origin)) {
    if (added.length >= prefetchBudget.perPage || preloadedChunks.size >= prefetchBudget.total) break;
    if (preloadedChunks.has(chunk)) continue;
    preloadedChunks.add(chunk);
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = chunk;
    if (nonce) link.nonce = nonce;
    link.setAttribute('data-pledge-prefetch', '');
    document.head.appendChild(link);
    added.push(chunk);
  }
  return added;
}

export interface FetchedPage {
  html: string;
  /** Inner markup of `#__pledge_root__`, or null when the document has none. */
  content: string | null;
  /** Parsed `window.__PLEDGE_ROUTE__` payload, or null when absent/malformed. */
  routeData: NavigationRouteData | null;
}

export async function fetchPage(path: string, signal?: AbortSignal): Promise<FetchedPage | null> {
  try {
    let html = takePrefetch(path);
    if (html === undefined) {
      // eslint-disable-next-line pledge/no-unsafe-fetch -- callers only pass paths already classified same-origin
      const res = await fetch(path, { signal });
      if (!isSwappablePage(res)) return null; // full navigation shows the real response
      html = await res.text();
    }
    return { html, content: extractRootContent(html), routeData: extractRouteData(html) };
  } catch (err) {
    // AbortError is expected when a newer navigation supersedes this one.
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    return null;
  }
}

/**
 * Elements that must never enter the live DOM via a navigation swap — either
 * code-execution primitives or document-level hijack points. SSR never emits
 * these inside `#__pledge_root__` (framework scripts live outside the root).
 */
// `template` is forbidden too: its children live in a DocumentFragment that
// querySelectorAll can't reach — an audited-out <script> inside a template
// would survive sanitization and could execute if later cloned into the DOM.
const FORBIDDEN_NAV_ELEMENTS = new Set(['script', 'iframe', 'object', 'embed', 'base', 'meta', 'link', 'template']);

/** Attributes whose values are URLs and therefore carry a scheme risk. */
const URL_ATTRIBUTES = new Set([
  'href',
  'src',
  'action',
  'formaction',
  'poster',
  'background',
  'data', // <object data=…>
  'xlink:href', // legacy SVG
]);

/** src-like attributes where data: media URIs are legitimate SSR output. */
const DATA_MEDIA_ATTRS = new Set(['src', 'srcset', 'poster', 'background']);

/**
 * Normalizes a URL attribute value for scheme checks: strips everything
 * outside printable ASCII — browsers ignore whitespace and control
 * characters inside schemes (`java\tscript:` parses as javascript:).
 */
function isDangerousUrlAttr(name: string, value: string): boolean {
  const v = value.replace(/[^!-~]+/g, '').toLowerCase();
  if (v.startsWith('javascript:') || v.startsWith('vbscript:')) return true;
  if (v.startsWith('data:')) {
    // data:media is legitimate in image/audio/video contexts only.
    if (DATA_MEDIA_ATTRS.has(name) && /^data:(image|audio|video|font)\//.test(v)) return false;
    return true;
  }
  return false;
}

/**
 * Sanitization seam for SPA page swaps (PJ-3). Parses fetched documents with
 * DOMParser — scripts in the parsed document are flagged non-executable by
 * the platform — then scrubs the residue that innerHTML *would* still run:
 * `on*` handler attributes, javascript:/vbscript:/hostile data: URLs, srcdoc,
 * and the element blocklist above. Returns the root's inner markup, or null
 * when the document has no `#__pledge_root__` (caller falls back to a hard
 * navigation, which is the safe outcome for malformed output).
 */
export function sanitizeNavigationMarkup(root: Element): string {
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (FORBIDDEN_NAV_ELEMENTS.has(el.tagName.toLowerCase())) {
      el.remove();
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'srcdoc') {
        el.removeAttribute(attr.name);
        continue;
      }
      // srcset is image-fetch context only — strip it if any candidate URL
      // carries a dangerous scheme rather than discarding it outright.
      if (name === 'srcset') {
        if (attr.value.split(',').some((c) => isDangerousUrlAttr('srcset', c.trim().split(/\s+/)[0] ?? ''))) {
          el.removeAttribute(attr.name);
        }
        continue;
      }
      if (URL_ATTRIBUTES.has(name) && isDangerousUrlAttr(name, attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  }
  return root.innerHTML;
}

function extractRootContent(html: string): string | null {
  if (typeof DOMParser === 'undefined') return null;
  // DOMParser is a Trusted Types sink; its output document is inert.
  const doc = new DOMParser().parseFromString(trustedHtml(html), 'text/html');
  const root = doc.getElementById('__pledge_root__');
  if (!root) return null;
  return sanitizeNavigationMarkup(root);
}

/**
 * Pulls the route data out of a fetched document: the `__pledge_route__`
 * JSON block, or the legacy `window.__PLEDGE_ROUTE__={...}` script. The
 * renderer escapes `<` inside the JSON, so matching up to the closing tag is safe.
 */
function extractRouteData(html: string): NavigationRouteData | null {
  try {
    const data = extractPageRouteData(html) as Partial<NavigationRouteData> | null;
    if (!data || typeof data.pattern !== 'string') return null;
    return {
      pattern: data.pattern,
      params: data.params ?? {},
      searchParams: data.searchParams ?? {},
      ...(data.input ? { input: data.input } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Extracts the `<title>` text so SPA navigation can update document.title.
 * Parsed, not matched: the raw markup is entity-escaped (`&amp;`), and
 * document.title takes plain text. DOMParser documents run no scripts.
 */
function extractTitle(html: string): string | null {
  if (typeof DOMParser === 'undefined') return null;
  // DOMParser is a Trusted Types sink (see extractRootContent).
  const doc = new DOMParser().parseFromString(trustedHtml(html), 'text/html');
  return doc.querySelector('title') ? doc.title : null;
}

/**
 * Swaps `#__pledge_root__`'s inner markup. `content` must come from
 * `fetchPage`/`extractRootContent`, which sanitizes through
 * `sanitizeNavigationMarkup` — do not pass raw server responses here.
 */
function swapRootContent(content: string): void {
  const root = document.getElementById('__pledge_root__');
  if (!root) return;
  // `content` was scrubbed by sanitizeNavigationMarkup (see fetchPage).
  root.innerHTML = trustedHtml(content);
}

export interface RouteSwapContext {
  url: URL;
  /** Full fetched document. */
  html: string;
  /** Inner markup of `#__pledge_root__`. */
  content: string;
  /** Route data parsed from the fetched document (pattern/params/searchParams). */
  routeData: NavigationRouteData | null;
}

export interface SpaNavigationOptions {
  /**
   * Framework hook invoked with the fetched page. Return true when the new
   * route was mounted (the core then commits history/scroll); return false to
   * fall back to a full browser navigation.
   */
  onRoute: (ctx: RouteSwapContext) => boolean | Promise<boolean>;
  /**
   * Optional hook after the raw DOM swap — e.g. React re-binds pledge islands
   * here. Frameworks that remount inside onRoute don't need it.
   */
  onSwap?: () => void;
  /** Anchor prefetch strategy. 'intent' prefetches on hover/focus/touch. */
  prefetch?: 'intent' | 'none';
  /** Root element id whose content gets swapped by the default swapContent. */
  rootId?: string;
}

export interface SpaNavigation {
  navigate: (to: string, options?: NavigateOptions) => Promise<void>;
  prefetch: (href: string, priority?: 'high' | 'low' | 'auto') => void;
  /** Removes all listeners (page teardown / HMR). */
  destroy: () => void;
}

/**
 * The currently installed navigation implementation — registered by
 * `installSpaNavigation` (plain client scripts) or by React's
 * RouterProvider, so `navigate()`/`prefetch()` below work identically in app
 * code regardless of framework.
 */
let activeNavigation: Pick<SpaNavigation, 'navigate' | 'prefetch'> | null = null;

/**
 * Registers the active SPA navigation implementation. Returns an unregister
 * function (used by React's RouterProvider on unmount / installSpaNavigation's
 * destroy()).
 */
export function registerSpaNavigation(
  nav: Pick<SpaNavigation, 'navigate' | 'prefetch'>,
): () => void {
  const prev = activeNavigation;
  activeNavigation = nav;
  return () => {
    if (activeNavigation === nav) activeNavigation = prev;
  };
}

/**
 * Framework-agnostic programmatic navigation — the same-origin
 * `<a>` interception covers plain anchors, and this covers imperative
 * navigation (`navigate('/checkout')`). Without an installed router it falls
 * back to a full browser navigation.
 */
export function navigate(to: string, options?: NavigateOptions): Promise<void> {
  if (activeNavigation) return activeNavigation.navigate(to, options);
  if (typeof window !== 'undefined') window.location.href = to;
  return Promise.resolve();
}

/**
 * Installs delegated SPA navigation for non-React renderers: every same-origin
 * `<a href>` click is intercepted (no Link component needed), history and
 * scroll restoration are handled, and `onRoute` decides how the fetched page
 * is mounted. Anchors opt out via `target`, `download`, `data-pledge-reload`,
 * external URLs, or modifier-clicks — all left to the browser.
 */
export function installSpaNavigation(options: SpaNavigationOptions): SpaNavigation {
  const { onRoute, onSwap, prefetch = 'intent' } = options;

  const scrollPositions = new Map<string, number>();
  let currentScroll = 0;
  let navSeq = 0;
  let abortController: AbortController | null = null;

  // Positions are saved and read under the same key (path + query). On
  // popstate the location has already changed, so the page being left is
  // tracked in `currentKey` rather than read back from window.location.
  const scrollKey = () => window.location.pathname + window.location.search;
  let currentKey = scrollKey();
  const saveScroll = () => scrollPositions.set(currentKey, currentScroll);

  const onScroll = () => {
    currentScroll = window.scrollY;
  };

  async function applyNavigation(url: URL, page: FetchedPage): Promise<boolean> {
    if (!page || page.content == null) return false;
    const handled = await onRoute({
      url,
      html: page.html,
      content: page.content,
      routeData: page.routeData,
    });
    if (!handled) return false;
    if (page.routeData) {
      (window as { __PLEDGE_ROUTE__?: NavigationRouteData }).__PLEDGE_ROUTE__ = page.routeData;
    }
    onSwap?.();
    const title = extractTitle(page.html);
    if (title !== null) document.title = title;
    return true;
  }

  async function navigate(to: string, navOpts: NavigateOptions = {}): Promise<void> {
    const { scroll = true, replace = false } = navOpts;
    const target = classifyNavigation(to, window.location.origin);
    if (!target.safe) return;
    if (target.external) {
      // pushState rejects cross-origin URLs, so hand off to the browser.
      window.location.href = target.url.href;
      return;
    }
    const url = target.url;

    if (url.pathname === window.location.pathname && url.search === window.location.search) {
      if (scroll && !url.hash) window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    saveScroll();

    // Abort any in-flight navigation fetch before starting a new one.
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;
    const seq = ++navSeq;

    const page = await fetchPage(target.fetchPath, controller.signal);

    // A newer navigation started before this one resolved — discard.
    if (seq !== navSeq) return;

    if (!page || !(await applyNavigation(url, page))) {
      window.location.href = to;
      return;
    }

    if (replace) {
      window.history.replaceState({}, '', to);
    } else {
      window.history.pushState({}, '', to);
    }

    currentKey = scrollKey();
    // A new navigation starts at the top (or at its #hash target);
    // `scroll: false` keeps the current position. Saved positions are only
    // restored on back/forward.
    if (scroll) {
      requestAnimationFrame(() => {
        const hashTarget = url.hash ? document.getElementById(decodeURIComponent(url.hash.slice(1))) : null;
        if (hashTarget) hashTarget.scrollIntoView();
        else window.scrollTo(0, 0);
      });
    }
  }

  function isPlainAnchorClick(e: MouseEvent, anchor: HTMLAnchorElement): boolean {
    if (e.defaultPrevented || e.button !== 0) return false;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
    if (anchor.target && anchor.target !== '_self') return false;
    if (anchor.hasAttribute('download')) return false;
    if (anchor.hasAttribute('data-pledge-reload') || anchor.hasAttribute('data-no-spa')) return false;
    return true;
  }

  const onClick = (e: MouseEvent) => {
    const anchor = (e.target as HTMLElement | null)?.closest?.('a[href]');
    if (!anchor || !(anchor instanceof HTMLAnchorElement)) return;
    if (!isPlainAnchorClick(e, anchor)) return;
    const target = classifyNavigation(anchor.getAttribute('href') ?? '', window.location.origin);
    if (!target.safe || target.external) return;
    // Same-page hash links are plain anchor scrolling — leave to the browser.
    if (
      target.url.pathname === window.location.pathname &&
      target.url.search === window.location.search &&
      target.url.hash
    ) {
      return;
    }
    e.preventDefault();
    void navigate(anchor.getAttribute('href') ?? '', {});
  };

  const onPrefetchIntent = (e: Event) => {
    const anchor = (e.target as HTMLElement | null)?.closest?.('a[href]');
    if (!(anchor instanceof HTMLAnchorElement)) return;
    prefetchPage(anchor.getAttribute('href') ?? '', 'auto');
  };

  const onPopState = async () => {
    // Remember where the page being left was scrolled to.
    saveScroll();
    currentKey = scrollKey();
    // Participate in the nav sequence: a popstate supersedes any in-flight
    // navigate() and is itself superseded by a newer one.
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;
    const seq = ++navSeq;
    const path = window.location.pathname + window.location.search;
    const page = await fetchPage(path, controller.signal);
    if (seq !== navSeq) return;
    const url = new URL(window.location.href);
    if (!page || !(await applyNavigation(url, page))) {
      window.location.reload();
      return;
    }
    const saved = scrollPositions.get(scrollKey());
    requestAnimationFrame(() => {
      window.scrollTo(0, saved ?? 0);
    });
  };

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('popstate', onPopState);
  document.addEventListener('click', onClick);
  if (prefetch === 'intent') {
    document.addEventListener('mouseover', onPrefetchIntent);
    document.addEventListener('focusin', onPrefetchIntent);
    document.addEventListener('touchstart', onPrefetchIntent, { passive: true });
  }

  const navigation: SpaNavigation = {
    navigate,
    prefetch: prefetchPage,
    destroy() {
      unregister();
      abortController?.abort();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('popstate', onPopState);
      document.removeEventListener('click', onClick);
      document.removeEventListener('mouseover', onPrefetchIntent);
      document.removeEventListener('focusin', onPrefetchIntent);
      document.removeEventListener('touchstart', onPrefetchIntent);
    },
  };
  const unregister = registerSpaNavigation(navigation);
  return navigation;
}

export { extractRootContent, swapRootContent };
