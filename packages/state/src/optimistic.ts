import { useState, useCallback, useRef, useEffect } from 'react';

export interface OptimisticOptions<T> {
  /** Called when the server confirms the update. */
  onConfirm?: (value: T) => void;
  /** Called when the server rejects the update — should rollback. */
  onRollback?: (error: Error, previousValue: T) => void;
}

export function useOptimisticState<T>(
  serverState: T,
  options: OptimisticOptions<T> = {},
): [T, (optimistic: T, mutation: () => Promise<T>) => Promise<void>] {
  const { onConfirm, onRollback } = options;
  const [optimisticState, setOptimisticState] = useState<T>(serverState);
  const serverRef = useRef<T>(serverState);
  /** Mutations under way, and the number of the latest one: only that one decides what is shown. */
  const pendingRef = useRef(0);
  const latestRef = useRef(0);

  // Propagate later server refreshes into the state — but not while a mutation
  // is in flight (that would clobber the optimistic value). Previously the hook
  // captured only the initial serverState, so subsequent prop changes were lost.
  useEffect(() => {
    serverRef.current = serverState;
    if (pendingRef.current === 0) setOptimisticState(serverState);
  }, [serverState]);

  const applyOptimistic = useCallback(
    async (optimistic: T, mutation: () => Promise<T>) => {
      const mine = ++latestRef.current;
      pendingRef.current++;
      setOptimisticState(optimistic);
      let confirmed: T;
      try {
        confirmed = await mutation();
      } catch (err) {
        pendingRef.current--;
        // Back to what the server last said, unless a later change is showing.
        if (mine === latestRef.current) setOptimisticState(serverRef.current);
        onRollback?.(err instanceof Error ? err : new Error(String(err)), serverRef.current);
        return;
      }
      pendingRef.current--;
      serverRef.current = confirmed;
      if (mine === latestRef.current) setOptimisticState(confirmed);
      onConfirm?.(confirmed);
    },
    [onConfirm, onRollback],
  );

  return [optimisticState, applyOptimistic];
}
