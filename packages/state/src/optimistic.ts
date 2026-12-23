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
  /** Mutations under way by number, with their optimistic value, in the order they began. */
  const pendingRef = useRef(new Map<number, T>());
  const countRef = useRef(0);
  /** The latest mutation the server confirmed: an earlier one that answers later is old news. */
  const confirmedRef = useRef(0);

  // Propagate later server refreshes into the state — but not while a mutation
  // is in flight (that would clobber the optimistic value). Previously the hook
  // captured only the initial serverState, so subsequent prop changes were lost.
  useEffect(() => {
    serverRef.current = serverState;
    if (pendingRef.current.size === 0) setOptimisticState(serverState);
  }, [serverState]);

  const applyOptimistic = useCallback(
    async (optimistic: T, mutation: () => Promise<T>) => {
      const mine = ++countRef.current;
      const pending = pendingRef.current;
      pending.set(mine, optimistic);
      setOptimisticState(optimistic);
      // The latest change still under way, else what the server last said.
      const settle = () => {
        pending.delete(mine);
        const [latest] = [...pending].filter(([n]) => n > confirmedRef.current).slice(-1);
        setOptimisticState(latest ? latest[1] : serverRef.current);
      };
      let confirmed: T;
      try {
        confirmed = await mutation();
      } catch (err) {
        settle();
        onRollback?.(err instanceof Error ? err : new Error(String(err)), serverRef.current);
        return;
      }
      if (mine > confirmedRef.current) {
        confirmedRef.current = mine;
        serverRef.current = confirmed;
      }
      settle();
      onConfirm?.(confirmed);
    },
    [onConfirm, onRollback],
  );

  return [optimisticState, applyOptimistic];
}
