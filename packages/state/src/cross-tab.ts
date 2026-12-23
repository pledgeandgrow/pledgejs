import { useState, useEffect, useCallback, useRef } from 'react';

export interface CrossTabOptions {
  /** BroadcastChannel name (default: 'pledgestack-cross-tab') */
  channelName?: string;
  /** Storage key for fallback (default: same as channelName) */
  storageKey?: string;
}

export function useCrossTabState<T>(
  key: string,
  defaultValue: T,
  options: CrossTabOptions = {},
): [T, (value: T | ((prev: T) => T)) => void, () => void] {
  const { channelName = 'pledgestack-cross-tab', storageKey = channelName } = options;
  const channelRef = useRef<BroadcastChannel | null>(null);
  const fullKey = `${storageKey}:${key}`;

  const readValue = useCallback((): T => {
    if (typeof window === 'undefined') return defaultValue;
    try {
      const raw = localStorage.getItem(fullKey);
      return raw ? (JSON.parse(raw) as T) : defaultValue;
    } catch {
      return defaultValue;
    }
  }, [fullKey, defaultValue]);

  // The first render uses the default on the server and in the browser
  // alike, so hydration matches; the stored value is read after mount.
  const [state, setState] = useState<T>(defaultValue);
  const stateRef = useRef(state);
  stateRef.current = state;
  const defaultRef = useRef(defaultValue);
  defaultRef.current = defaultValue;
  const readValueRef = useRef(readValue);
  readValueRef.current = readValue;

  useEffect(() => {
    const stored = readValueRef.current();
    stateRef.current = stored;
    setState(stored);
  }, [fullKey]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    if ('BroadcastChannel' in window) {
      channelRef.current = new BroadcastChannel(channelName);
      channelRef.current.onmessage = (e: MessageEvent) => {
        if (e.data?.key === key) {
          setState(e.data.cleared ? defaultRef.current : (e.data.value as T));
        }
      };
    }

    const onStorage = (e: StorageEvent) => {
      // Null: this key was removed, or (without a key) all of storage was.
      if (e.key === null || (e.key === fullKey && e.newValue === null)) setState(defaultRef.current);
      else if (e.key === fullKey && e.newValue !== null) {
        try {
          setState(JSON.parse(e.newValue) as T);
        } catch {
          /* ignore */
        }
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      channelRef.current?.close();
      window.removeEventListener('storage', onStorage);
    };
  }, [channelName, fullKey, key]);

  const setValue = useCallback(
    (value: T | ((prev: T) => T)) => {
      // Compute next and do the localStorage/broadcast side effects OUTSIDE the
      // updater — a setState updater must be pure (StrictMode runs it twice).
      const next = typeof value === 'function' ? (value as (p: T) => T)(stateRef.current) : value;
      stateRef.current = next;
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(fullKey, JSON.stringify(next));
        } catch {
          /* ignore */
        }
        channelRef.current?.postMessage({ key, value: next });
      }
      setState(next);
    },
    [fullKey, key],
  );

  const clear = useCallback(() => {
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem(fullKey);
      } catch {
        /* ignore */
      }
      channelRef.current?.postMessage({ key, cleared: true });
    }
    stateRef.current = defaultValue;
    setState(defaultValue);
  }, [fullKey, key, defaultValue]);

  return [state, setValue, clear];
}
