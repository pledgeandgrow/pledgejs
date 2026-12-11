/**
 * `action()` — the server-action builder behind `<Form>` (goals 65, 67, 70, 80).
 *
 * One definition gives you, in order:
 *   1. CSRF check (double-submit cookie `__pledge_csrf` vs `_csrf` field or
 *      `x-pledge-csrf` header) for requests that arrive over HTTP;
 *   2. a server-side double-submit guard (the `_submission` nonce `<Form>`
 *      renders — a second POST of the same form returns the first result);
 *   3. permission check (`permission`) → 401/403;
 *   4. schema validation (`input`) → 422 with per-field errors;
 *   5. the handler;
 *   6. an audit event (actor, action, target, diff with PII redacted) —
 *      recorded for every outcome, on by default;
 *   7. `revalidate` tags returned to the client's query cache.
 */

import { generateCsrfToken, csrfCookie, validateCsrfToken } from 'pledgestack-auth';
import { auditDiff, getDefaultAuditLog, type AuditLog } from './audit';
import { HttpError, type Actor, type Permissions } from './permissions';
import type { AnySchema, InferInput, ValidationErrors } from './schema';
import type { TenantScope } from './tenancy';

import { CSRF_COOKIE, CSRF_FIELD, CSRF_HEADER, FORM_FETCH_HEADER, SUBMISSION_FIELD } from './constants';

export { CSRF_COOKIE, CSRF_FIELD, CSRF_HEADER, FORM_FETCH_HEADER, SUBMISSION_FIELD };

export interface ActionContext {
  user?: (Actor & { id?: string }) | null;
  tenant?: TenantScope;
}

export type ActionResult<R> =
  | { ok: true; data: R; revalidate: string[] }
  | { ok: false; status: number; error: string; errors?: ValidationErrors; values?: Record<string, string> };

export interface ActionDefinition<S extends AnySchema | undefined, R, P extends string> {
  name: string;
  input?: S;
  permission?: P;
  permissions?: Permissions<P>;
  /** Query-cache tags to invalidate on success, e.g. `['orders']`. */
  revalidate?: string[];
  /** Audit options; `false` disables (not recommended). */
  audit?:
    | false
    | {
        log?: AuditLog;
        /** What was acted on — defaults to `<schema name>/<result.id>` when available. */
        target?: (input: ActionInput<S>, result: R | undefined) => string | undefined;
        /** Loads the record's state before the change (for the diff). */
        before?: (input: ActionInput<S>, ctx: ActionContext) => Promise<Record<string, unknown> | null | undefined>;
        /** Extracts the record's state after the change (defaults to the result object). */
        after?: (result: R, input: ActionInput<S>) => Record<string, unknown> | null | undefined;
      };
}

type ActionInput<S> = S extends AnySchema ? InferInput<S> : unknown;

export interface Action<S extends AnySchema | undefined, R> {
  readonly name: string;
  readonly revalidate: readonly string[];
  /** Runs with already-parsed input (JSON or object); no CSRF check — call from trusted server code. */
  run(input: unknown, ctx?: ActionContext): Promise<ActionResult<R>>;
  /** Runs from an HTTP request (form post or fetch): CSRF + double-submit guard first. */
  handleRequest(request: Request, ctx?: ActionContext): Promise<ActionResult<R>>;
  /** Type-only marker for the handler's input type. */
  readonly __input?: ActionInput<S>;
}

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k || Object.hasOwn(out, k)) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = part.slice(i + 1).trim();
    }
  }
  return out;
}

/** Issues a CSRF token and its `Set-Cookie` value, for the page that renders `<Form>`. */
/**
 * Double-submit CSRF check for handlers that read the body themselves (e.g.
 * multipart uploads): the submitted token must equal the CSRF cookie.
 */
export function verifyCsrf(request: Request, submitted: unknown): boolean {
  if (typeof submitted !== 'string') return false;
  return validateCsrfToken(parseCookies(request.headers.get('cookie'))[CSRF_COOKIE], submitted);
}

export function issueCsrfToken(): { token: string; setCookie: string } {
  const token = generateCsrfToken();
  return { token, setCookie: csrfCookie(token) };
}

/** Bounded memory of recent submission nonces → their results. */
class SubmissionGuard {
  private readonly seen = new Map<string, { at: number; result: Promise<ActionResult<unknown>> }>();
  constructor(private readonly ttlMs = 10 * 60_000, private readonly max = 5_000) {}
  run(key: string, fn: () => Promise<ActionResult<unknown>>): Promise<ActionResult<unknown>> {
    const now = Date.now();
    const hit = this.seen.get(key);
    if (hit && now - hit.at < this.ttlMs) return hit.result;
    const result = fn();
    this.seen.set(key, { at: now, result });
    // Failed validations may be corrected and resubmitted with the same nonce.
    void result.then((r) => { if (!r.ok) this.seen.delete(key); }, () => this.seen.delete(key));
    if (this.seen.size > this.max) this.seen.delete(this.seen.keys().next().value as string);
    return result;
  }
}

const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_FORM_BYTES = 1024 * 1024;

function formValues(data: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of data.entries()) {
    if (typeof v === 'string' && k !== CSRF_FIELD && k !== SUBMISSION_FIELD) out[k] = v;
  }
  return out;
}

export function action<S extends AnySchema | undefined, R, P extends string = string>(
  def: ActionDefinition<S, R, P>,
  handler: (input: ActionInput<S>, ctx: ActionContext) => Promise<R> | R,
): Action<S, R> {
  if (def.permission && !def.permissions) {
    throw new Error(`action(${def.name}): "permission" needs "permissions" (definePermissions result)`);
  }
  const guard = new SubmissionGuard();
  const revalidate = [...(def.revalidate ?? [])];
  const auditOpts = def.audit === false ? null : def.audit ?? {};
  const pii = def.input?.piiFields ?? [];

  async function audit(
    outcome: 'success' | 'denied' | 'invalid' | 'error',
    ctx: ActionContext,
    input: ActionInput<S> | undefined,
    before: Record<string, unknown> | null | undefined,
    result?: R,
  ): Promise<void> {
    if (!auditOpts) return;
    const log = auditOpts.log ?? getDefaultAuditLog();
    let target: string | undefined;
    let diff: ReturnType<typeof auditDiff> | undefined;
    if (outcome === 'success') {
      const after = auditOpts.after
        ? auditOpts.after(result as R, input as ActionInput<S>)
        : result && typeof result === 'object' ? (result as Record<string, unknown>) : (input as Record<string, unknown> | undefined);
      diff = auditDiff(before ?? {}, after ?? {}, pii);
      const id = after && typeof after.id === 'string' ? after.id : undefined;
      target = auditOpts.target ? auditOpts.target(input as ActionInput<S>, result) : id && def.input ? `${def.input.name}/${id}` : id;
    } else if (input !== undefined && auditOpts.target) {
      target = auditOpts.target(input, undefined);
    }
    await log.record({
      actor: ctx.user?.id ?? null,
      tenant: ctx.tenant?.tenantId,
      action: def.name,
      target,
      outcome,
      diff,
      pii,
    });
  }

  async function execute(raw: unknown, ctx: ActionContext, values?: Record<string, string>): Promise<ActionResult<R>> {
    if (def.permission && def.permissions) {
      if (!ctx.user) {
        await audit('denied', ctx, undefined, undefined);
        return { ok: false, status: 401, error: 'Unauthorized' };
      }
      if (!def.permissions.can(ctx.user, def.permission)) {
        await audit('denied', ctx, undefined, undefined);
        return { ok: false, status: 403, error: 'Forbidden' };
      }
    }
    let input: ActionInput<S>;
    if (def.input) {
      const parsed = raw instanceof FormData || raw instanceof URLSearchParams ? def.input.parseForm(raw) : def.input.parse(raw);
      if (!parsed.ok) {
        await audit('invalid', ctx, undefined, undefined);
        return { ok: false, status: 422, error: 'Validation failed', errors: parsed.errors, values };
      }
      input = parsed.value as ActionInput<S>;
    } else {
      input = raw as ActionInput<S>;
    }
    let before: Record<string, unknown> | null | undefined;
    try {
      before = auditOpts?.before ? await auditOpts.before(input, ctx) : undefined;
      const data = await handler(input, ctx);
      await audit('success', ctx, input, before, data);
      return { ok: true, data, revalidate };
    } catch (e) {
      if (e instanceof HttpError) {
        await audit(e.status === 403 || e.status === 401 ? 'denied' : 'error', ctx, input, before);
        return { ok: false, status: e.status, error: e.message };
      }
      await audit('error', ctx, input, before);
      throw e;
    }
  }

  return {
    name: def.name,
    revalidate,
    run: (input, ctx = {}) => execute(input, ctx),
    async handleRequest(request, ctx = {}) {
      if (request.method !== 'POST') return { ok: false, status: 405, error: 'Method Not Allowed' };
      const len = Number(request.headers.get('content-length') ?? '0');
      if (len > MAX_FORM_BYTES) return { ok: false, status: 413, error: 'Payload Too Large' };
      const type = request.headers.get('content-type') ?? '';
      let body: unknown;
      let submitted: string | undefined;
      let csrf: string | undefined = request.headers.get(CSRF_HEADER) ?? undefined;
      let values: Record<string, string> | undefined;
      try {
        if (type.includes('application/json')) {
          body = await request.json();
          if (body && typeof body === 'object') {
            const b = body as Record<string, unknown>;
            if (typeof b[CSRF_FIELD] === 'string') csrf ??= b[CSRF_FIELD] as string;
            if (typeof b[SUBMISSION_FIELD] === 'string') submitted = b[SUBMISSION_FIELD] as string;
          }
        } else {
          const data = await request.formData();
          const c = data.get(CSRF_FIELD);
          if (typeof c === 'string') csrf ??= c;
          const s = data.get(SUBMISSION_FIELD);
          if (typeof s === 'string') submitted = s;
          values = formValues(data);
          // Never echo PII back into a re-rendered form's markup by default.
          for (const k of pii) delete values[k];
          body = data;
        }
      } catch {
        return { ok: false, status: 400, error: 'Malformed body' };
      }
      const cookies = parseCookies(request.headers.get('cookie'));
      if (!validateCsrfToken(cookies[CSRF_COOKIE], csrf)) {
        await audit('denied', ctx, undefined, undefined);
        return { ok: false, status: 403, error: 'Invalid CSRF token' };
      }
      if (submitted !== undefined && NONCE_RE.test(submitted)) {
        const key = `${ctx.user?.id ?? 'anon'}|${submitted}`;
        return guard.run(key, () => execute(body, ctx, values) as Promise<ActionResult<unknown>>) as Promise<ActionResult<R>>;
      }
      return execute(body, ctx, values);
    },
  };
}

/**
 * Turns an action result into a Response. Enhanced `<Form>` submissions
 * (header `x-pledge-form: 1`) get JSON; plain no-JS posts get a 303 to
 * `redirectTo` on success. A failed no-JS post returns `null` so the page
 * re-renders `<Form errors={result.errors} values={result.values}>` with
 * the result's status.
 */
export function formResponse<R>(
  result: ActionResult<R>,
  request: Request,
  opts: { redirectTo?: string } = {},
): Response | null {
  if (request.headers.get(FORM_FETCH_HEADER) === '1' || (request.headers.get('accept') ?? '').includes('application/json')) {
    return Response.json(result, { status: result.ok ? 200 : result.status, headers: { 'cache-control': 'no-store' } });
  }
  if (result.ok) {
    const to = opts.redirectTo ?? '/';
    if (!to.startsWith('/') || to.startsWith('//') || to.includes('\\')) throw new Error('formResponse: redirectTo must be a same-origin path');
    return new Response(null, { status: 303, headers: { location: to } });
  }
  return null;
}
