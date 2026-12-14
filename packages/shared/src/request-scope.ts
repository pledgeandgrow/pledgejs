/**
 * Request-scoped storage that browser-safe packages can use on the server.
 *
 * Server-side caches in `client` and `core` (`prefetchQuery`, `memoize`)
 * must hold data for one request only: a module-level Map is shared by every
 * visitor of the process. Those packages cannot import `node:async_hooks`,
 * so the server installs this hook (backed by its request AsyncLocalStorage)
 * and they ask it for a per-request slot.
 */
type RequestScopeHook = <T>(key: string, init: () => T) => T | null;

const HOOK = Symbol.for('pledgestack.requestScope');

/** Server only: install the hook that resolves the current request's slots. */
export function installRequestScope(hook: RequestScopeHook): void {
  (globalThis as Record<symbol, unknown>)[HOOK] = hook;
}

/**
 * The current request's value for `key`, created with `init` on first use.
 * Returns null outside a request (or before a server installed the hook):
 * callers must then not cache at all rather than fall back to a shared store.
 */
export function requestScoped<T>(key: string, init: () => T): T | null {
  const hook = (globalThis as Record<symbol, unknown>)[HOOK] as RequestScopeHook | undefined;
  return hook ? hook(key, init) : null;
}
