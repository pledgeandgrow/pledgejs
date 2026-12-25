import { f, HttpError, httpErrorResponse, type ActionResult } from 'pledgestack/kit';
import { safeValidate, untrusted } from 'pledgestack/server';

/**
 * Turns an action result into the response a plain HTML form expects: a
 * 303 to the next page, a 303 to the step-up page when a fresh second
 * factor is needed, or a 303 back with an error *code* (never a message
 * from the request) that the page maps to text. JSON clients get JSON.
 */

export const ERROR_CODES = {
  forbidden: 'You do not have permission to do that.',
  'two-person': 'A refund must be approved by someone other than the person who requested it.',
  conflict: 'That record changed in the meantime — reload and try again.',
  'over-refund': 'That is more than can still be refunded on this order.',
  invalid: 'Some fields are missing or invalid.',
  csrf: 'Your form expired. Reload the page and try again.',
  'not-found': 'Not found.',
  gone: 'This customer was erased.',
  confirm: 'Type the confirmation phrase exactly to continue.',
  'flag-off': 'This feature is switched off.',
  'bad-code': 'That code is not valid (or was already used). Wait for the next one.',
  login: 'Email or password is incorrect.',
  locked: 'Too many failed attempts. Try again in a few minutes.',
  error: 'Something went wrong. The incident was logged.',
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export function errorMessage(code: string | undefined): string | null {
  if (!code) return null;
  return Object.hasOwn(ERROR_CODES, code) ? ERROR_CODES[code as ErrorCode] : ERROR_CODES.error;
}

export function errorCode(result: { status: number; error: string }): ErrorCode {
  const { status, error } = result;
  if (status === 403 && /two-person|someone other than/i.test(error)) return 'two-person';
  if (status === 403 && /CSRF/i.test(error)) return 'csrf';
  if (status === 403 && /flag/i.test(error)) return 'flag-off';
  if (status === 403 && /code/i.test(error)) return 'bad-code';
  if (status === 401 || status === 403) return 'forbidden';
  if (status === 404) return 'not-found';
  if (status === 409 && /refunded/i.test(error)) return 'over-refund';
  if (status === 409) return 'conflict';
  if (status === 410) return 'gone';
  if (status === 422) return 'invalid';
  if (status === 428) return 'confirm';
  return 'error';
}

/** A same-origin path with only safe characters (for `next` and `back`). */
export function safePath(p: unknown, fallback: `/${string}` = '/'): `/${string}` {
  return typeof p === 'string' && /^\/(?!\/)[A-Za-z0-9/_?=&.-]{0,200}$/.test(p) && !p.includes('..') ? (p as `/${string}`) : fallback;
}

function wantsJson(request: Request): boolean {
  return (request.headers.get('accept') ?? '').includes('application/json');
}

function redirect(location: string, extra: Record<string, string> = {}): Response {
  return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store', ...extra } });
}

function withQuery(path: string, key: string, value: string): string {
  return `${path}${path.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(value)}`;
}

export function actionResponse<R>(
  request: Request,
  result: ActionResult<R>,
  opts: { success: `/${string}`; back: `/${string}`; headers?: Record<string, string> },
): Response {
  if (wantsJson(request)) {
    return Response.json(result.ok ? { ok: true } : { ok: false, error: result.error, stepUp: 'stepUp' in result ? result.stepUp : undefined }, { status: result.ok ? 200 : result.status, headers: { 'cache-control': 'no-store' } });
  }
  if (result.ok) return redirect(opts.success, opts.headers);
  if ('stepUp' in result && result.stepUp) return redirect(withQuery('/step-up', 'next', opts.back));
  return redirect(withQuery(opts.back, 'error', errorCode(result)));
}

/** For thrown errors (401 from requireRequest etc.): HTML forms go to /login, everything else gets the status. */
export function errorResponse(request: Request, e: unknown): Response {
  if (e instanceof HttpError && e.status === 401 && !wantsJson(request)) return redirect('/login');
  if (!(e instanceof HttpError)) console.error('[ops-console] request failed:', e instanceof Error ? e.message : 'unknown error');
  return httpErrorResponse(e);
}

/** The id a form names, for the redirect after it. The action checks the form itself. */
export async function formId(request: Request, field = 'id'): Promise<string | undefined> {
  const form = await request.clone().formData().catch(() => null);
  const id = safeValidate(f.string({ max: 64 }), untrusted(form?.get(field), 'text'));
  return id.ok ? id.value : undefined;
}
