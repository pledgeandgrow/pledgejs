/**
 * Bridge between the request handler (no Node-only imports — it also runs on
 * edge adapters) and the per-route egress scope that `pledge start` installs
 * (runtime-security.ts, ROADMAP-2 goal 146). When nothing is installed both
 * calls are no-ops.
 */
export interface EgressScopeHook {
  /** Runs one request inside a fresh scope. */
  run<T>(fn: () => T): T;
  /** Narrows the current request's scope to the matched route module. */
  enter(routeFilePath: string): void;
}

const KEY = Symbol.for('pledgestack.egressScope');

export function setEgressScopeHook(hook: EgressScopeHook | null): void {
  (globalThis as Record<symbol, unknown>)[KEY] = hook ?? undefined;
}

export function egressScopeHook(): EgressScopeHook | undefined {
  return (globalThis as Record<symbol, unknown>)[KEY] as EgressScopeHook | undefined;
}
