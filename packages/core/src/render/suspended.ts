/** React's renderToString met a component that waits (React error 426). */
export function isSuspended(err: unknown): boolean {
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause : err;
  return cause instanceof Error && /suspended while responding to synchronous input|Minified React error #426\b/.test(cause.message);
}
