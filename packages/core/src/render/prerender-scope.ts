import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Marks "this render runs at build time, without a request". `cookies()`,
 * `headers()` and the other request helpers (pledgestack-server) set
 * `usedRequest` before they throw, so a page is recognized as personal even
 * when app code or an error.tsx swallows that error. The store is shared
 * through a global symbol: the app bundle has its own copy of the helpers.
 */
interface PrerenderScope {
  usedRequest: boolean;
}

const KEY = Symbol.for('pledgestack.prerender');

function scope(): AsyncLocalStorage<PrerenderScope> {
  const g = globalThis as unknown as Record<symbol, AsyncLocalStorage<PrerenderScope> | undefined>;
  return (g[KEY] ??= new AsyncLocalStorage<PrerenderScope>());
}

/** The page asked for the visitor's request, so its HTML must not be stored. */
export class RequestDataError extends Error {
  readonly name = 'RequestDataError';
}

/** Renders without a request; throws `RequestDataError` when the render asked for one. */
export async function withoutRequest<T>(render: () => T | Promise<T>): Promise<T> {
  const state: PrerenderScope = { usedRequest: false };
  try {
    const out = await scope().run(state, async () => render());
    if (!state.usedRequest) return out;
  } catch (err) {
    if (!state.usedRequest) throw err;
  }
  throw new RequestDataError('reads the request (cookies, headers or session)');
}
