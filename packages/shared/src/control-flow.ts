/**
 * Control-flow errors: `redirect()`, `notFound()` and HTTP errors
 * (`pledgestack/kit`'s HttpError family, or anything with the HttpError
 * shape) are thrown to stop a render or an action and turn into a real
 * response (3xx/4xx). They are not failures: a render path must never catch
 * one and fall back to another render, and a renderer must not answer 200
 * after one was thrown.
 *
 * Recognised by name and shape so renderers need no import from the server.
 */
export function isControlFlowError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'RedirectError' || err.name === 'NotFoundError' || err.name === 'ServerFnValidationError') return true;
  const status = (err as Error & { status?: unknown }).status;
  const statusOk = typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 499;
  if (!statusOk) return false;
  if (/^(HttpError|UnauthorizedError|ForbiddenError)$/.test(err.name)) return true;
  return typeof (err as Error & { toResponse?: unknown }).toResponse === 'function';
}
