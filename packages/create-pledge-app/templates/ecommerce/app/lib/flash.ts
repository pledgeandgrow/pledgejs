import { f, httpErrorResponse, formResponse } from 'pledgestack/kit';
import { cookie, cookies } from 'pledgestack/server';

/**
 * What a form without JavaScript says after its redirect: "Saved", or what
 * was wrong and the values to fill in again. It travels in an httpOnly
 * cookie that the next page reads once.
 */
export interface Flash {
  ok?: string;
  error?: string;
  /** Messages by field name, for `<Form errors>`. */
  errors?: Record<string, string>;
  /** What was typed, for `<Form values>`. Personal data is left out by the toolkit. */
  values?: Record<string, unknown>;
}

const COOKIE = 'flash';
const OPTIONS = { path: '/', sameSite: 'lax', httpOnly: true } as const;

export function setFlash(flash: Flash): void {
  let text = JSON.stringify(flash);
  // Browsers drop cookies over 4 KB: keep the message, lose the values.
  if (encodeURIComponent(text).length > 3500) text = JSON.stringify({ ok: flash.ok, error: flash.error?.slice(0, 300) });
  cookies((jar) => jar.set(COOKIE, text, { ...OPTIONS, maxAge: 60 }));
}

/** The message left by the last form, once. */
export async function takeFlash(): Promise<Flash> {
  const raw = cookie(COOKIE, f.text({ max: 4000 }));
  if (!raw) return {};
  cookies((jar) => jar.set(COOKIE, '', { ...OPTIONS, maxAge: 0 }));
  try {
    const flash: unknown = JSON.parse(raw);
    return typeof flash === 'object' && flash !== null ? flash : {};
  } catch {
    return {};
  }
}

type Result = Parameters<typeof formResponse>[0];

/** A form sent by the browser itself: the answer is a page someone reads. Scripts and API clients get JSON. */
function isPageLoad(request: Request): boolean {
  return (request.headers.get('accept') ?? '').includes('text/html');
}

export function seeOther(location: string): Response {
  return new Response(null, { status: 303, headers: { location } });
}

/** Answers a form: on to `to` with a message, or back to `errorTo` with what was wrong. */
export function formReply(result: Result, request: Request, opts: { to: string; errorTo?: string; ok?: string }): Response {
  const page = isPageLoad(request);
  if (page && result.ok && opts.ok) setFlash({ ok: opts.ok });
  if (page && !result.ok) {
    const { error, errors, values } = result;
    setFlash({ error: errors ? 'Please check the marked fields.' : readable(result.status, error), errors, values });
    return seeOther(opts.errorTo ?? opts.to);
  }
  return formResponse(result, request, { redirectTo: opts.to }) ?? Response.json(result, { status: result.ok ? 200 : result.status });
}

/** The same for an error thrown on the way: a message on the page, or JSON. */
export async function formError(e: unknown, request: Request, errorTo: string): Promise<Response> {
  const response = httpErrorResponse(e);
  // Not signed in: there is no page to go back to.
  if (!isPageLoad(request) || response.status === 401) return response;
  const { error } = (await response.json()) as { error?: string };
  setFlash({ error: readable(response.status, error) });
  return seeOther(errorTo);
}

function readable(status: number, error?: string): string {
  if (/csrf/i.test(error ?? '')) return 'This page was open for too long. Please try again.';
  if (status === 403) return 'Your role does not allow this.';
  return error || 'Something went wrong. Please try again.';
}
