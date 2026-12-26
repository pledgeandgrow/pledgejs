import { isControlFlowError, scrubError, scrubSensitiveText, type RouteMatch } from 'pledgestack-shared';

/**
 * Logs an error thrown after the first part of a streamed page was sent. The
 * status line is gone by then, so the visitor keeps the loading fallback and
 * the response stays a 200: without this line nothing would say why.
 */
export function logStreamError(error: unknown, match: RouteMatch): void {
  if (isControlFlowError(error)) return;
  const shown = error instanceof Error ? scrubError(error) : scrubSensitiveText(String(error));
  console.error(`[pledgestack] ${match.route.pattern} failed after its first part was sent, so the visitor sees the loading fallback:`, shown);
}
