/**
 * Trace hooks (ROADMAP-2 goal 183): a tiny, dependency-free seam between the
 * packages that do traced work (kit actions, DB queries, jobs) and the tracer
 * in `pledgestack-server` (`initTracing`). Packages call `traceSpan()`; when
 * no tracer is registered it simply runs the function.
 *
 * Context crosses process boundaries (a job enqueued during a request and run
 * later) as a W3C `traceparent` string: `currentTraceparent()` captures it,
 * `runWithTraceparent()` continues the trace.
 *
 * The registry lives on `globalThis` under a `Symbol.for` key, so two bundled
 * copies of this module (an app bundle and a dependency) share one tracer.
 */

export type TraceAttributes = Record<string, string | number | boolean>;

export interface TraceHooks {
  /** Runs `fn` inside a child span of the active span (or of `traceparent`). */
  withSpan<T>(name: string, attributes: TraceAttributes, fn: () => T): T;
  /** W3C traceparent of the active span, or null when none is active. */
  currentTraceparent(): string | null;
  /** Runs `fn` with `traceparent` as the active remote parent. */
  withTraceparent<T>(traceparent: string, fn: () => T): T;
}

const KEY = Symbol.for('pledgestack.traceHooks');

type Holder = { [KEY]?: TraceHooks | null };

/** Registers (or clears, with null) the process-wide tracer. */
export function setTraceHooks(hooks: TraceHooks | null): void {
  (globalThis as Holder)[KEY] = hooks;
}

export function getTraceHooks(): TraceHooks | null {
  return (globalThis as Holder)[KEY] ?? null;
}

/** Runs `fn` in a span named `name` when a tracer is registered. */
export function traceSpan<T>(name: string, attributes: TraceAttributes, fn: () => T): T {
  const hooks = getTraceHooks();
  return hooks ? hooks.withSpan(name, attributes, fn) : fn();
}

export function currentTraceparent(): string | null {
  return getTraceHooks()?.currentTraceparent() ?? null;
}

export function runWithTraceparent<T>(traceparent: string | null | undefined, fn: () => T): T {
  const hooks = getTraceHooks();
  return hooks && traceparent && parseTraceparent(traceparent) ? hooks.withTraceparent(traceparent, fn) : fn();
}

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/** Parses a W3C traceparent (version 00); null when malformed or all-zero. */
export function parseTraceparent(value: string): { traceId: string; spanId: string; sampled: boolean } | null {
  const m = TRACEPARENT.exec(value.trim().toLowerCase());
  if (!m || /^0+$/.test(m[1]) || /^0+$/.test(m[2])) return null;
  return { traceId: m[1], spanId: m[2], sampled: (parseInt(m[3], 16) & 1) === 1 };
}

export function formatTraceparent(traceId: string, spanId: string, sampled = true): string {
  return `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`;
}
