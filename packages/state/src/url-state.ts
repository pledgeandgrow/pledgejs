import { useState, useEffect, useCallback, useRef } from 'react';

/** Fired on `window` when a `useUrlState` setter changes the URL. */
export const URL_STATE_EVENT = 'pledge:urlstate';

export interface UrlStateOptions {
  /** Replace history entry instead of pushing (default: false) */
  replace?: boolean;
}

export function useUrlState<T>(
  key: string,
  defaultValue: T,
  options: UrlStateOptions = {},
): [T, (value: T | ((prev: T) => T)) => void] {
  const { replace = false } = options;

  const readValue = useCallback((): T => {
    if (typeof window === 'undefined') return defaultValue;
    const params = new URLSearchParams(window.location.search);
    const raw = params.get(key);
    if (raw === null) return defaultValue;
    try {
      const value = JSON.parse(raw) as unknown;
      // `?q=2026`, typed or linked by hand, is the text "2026" where text is expected.
      return (typeof defaultValue === 'string' && typeof value !== 'string' ? raw : value) as T;
    } catch {
      return raw as unknown as T;
    }
  }, [key, defaultValue]);

  // The first render uses the default on the server and in the browser
  // alike, so hydration matches; the URL value is read after mount.
  const [state, setState] = useState<T>(defaultValue);
  const stateRef = useRef(state);
  stateRef.current = state;
  const readValueRef = useRef(readValue);
  readValueRef.current = readValue;

  useEffect(() => {
    const fromUrl = readValueRef.current();
    stateRef.current = fromUrl;
    setState(fromUrl);
  }, [key]);

  const setValue = useCallback(
    (value: T | ((prev: T) => T)) => {
      // Compute next and perform the URL side effect OUTSIDE the state updater —
      // a setState updater must be pure and can run twice under StrictMode /
      // concurrent rendering, which would push history twice.
      const next = typeof value === 'function' ? (value as (p: T) => T)(stateRef.current) : value;
      // Skip redundant updates: if the value is unchanged, don't push a new
      // history entry or dispatch a popstate event — that would create a
      // no-op history entry and trigger a needless re-render cycle.
      if (Object.is(next, stateRef.current)) return;
      stateRef.current = next;
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        params.set(key, JSON.stringify(next));
        const url = `${window.location.pathname}?${params.toString()}${window.location.hash}`;
        if (replace) {
          window.history.replaceState(window.history.state, '', url);
        } else {
          window.history.pushState({}, '', url);
        }
        // Tell other useUrlState hooks — not the routers. A synthetic
        // `popstate` looked like Back/Forward to them: RouterProvider
        // reloaded the page and SPA navigation refetched it on every set.
        window.dispatchEvent(new Event(URL_STATE_EVENT));
      }
      setState(next);
    },
    [key, replace],
  );

  useEffect(() => {
    const onPop = () => setState(readValue());
    window.addEventListener('popstate', onPop);
    window.addEventListener(URL_STATE_EVENT, onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener(URL_STATE_EVENT, onPop);
    };
  }, [readValue]);

  return [state, setValue];
}
