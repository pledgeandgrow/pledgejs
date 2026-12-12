/**
 * Thenable — a value that can be awaited but also accessed synchronously.
 * Used by cookies(), headers(), searchParams(), params() to support both
 * sync access (legacy) and `await` pattern (Next.js 15 style).
 */
export type Thenable<T> = T & {
  then<R = T>(onfulfilled?: ((value: T) => R | PromiseLike<R>) | null, onrejected?: ((reason: unknown) => R | PromiseLike<R>) | null): Promise<R>;
};

/**
 * Wraps a plain value in a thenable so `await value()` works while
 * sync access still returns the value directly.
 */
export function makeThenable<T extends Record<string, unknown>>(value: T): Thenable<T> {
  // Resolve with a plain copy: resolving with `value` itself (a thenable)
  // makes the promise adopt it again, forever — `await cookies()` never
  // settled and grew the heap until the process died. Non-enumerable, so
  // `then` is never mistaken for a cookie or header when iterated.
  Object.defineProperty(value, 'then', {
    value: (onfulfilled?: ((v: T) => unknown) | null, onrejected?: ((reason: unknown) => unknown) | null) =>
      Promise.resolve({ ...value } as T).then(onfulfilled, onrejected),
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return value as Thenable<T>;
}
