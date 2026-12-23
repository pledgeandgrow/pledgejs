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
 *
 * With `protect`, a guarded form (form-guard.ts) is checked before all of
 * these: rate limits and lockouts, a signed single-use form token bound to
 * the browser, the user and the form's fields, a honeypot, a minimum fill
 * time and proof of work.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { recordAccessCheck, traceSpan, readCsrfCookie, csrfCookieSecure } from 'pledgestack-shared';
import { readLimitedBody, BodyTooLargeError } from 'pledgestack-shared/limited-body';
import { generateCsrfToken, csrfCookie, validateCsrfToken, checkStepUp, type StepUpPolicy, type StepUpSession } from 'pledgestack-auth';
import { auditDiff, getDefaultAuditLog, type AuditLog } from './audit';
import { HttpError, ValidationError, type Actor, type Permissions } from './permissions';
import type { AnySchema, InferInput, ValidationErrors } from './schema';
import type { TenantScope } from './tenancy';

import { CONFIRM_FIELD, CSRF_COOKIE, CSRF_HOST_COOKIE, CSRF_FIELD, CSRF_HEADER, FORM_FETCH_HEADER, GUARD_FIELD, POW_FIELD, SUBMISSION_FIELD } from './constants';
import {
  checkGuard,
  GUARD_ERROR,
  honeypotName,
  issueGuard,
  RATE_LIMIT_ERROR,
  recordFailure,
  resolveProtection,
  type FormGuard,
  type FormProtection,
  type IssueGuardInput,
  type ProtectPreset,
} from './form-guard';

export { CONFIRM_FIELD, CSRF_COOKIE, CSRF_HOST_COOKIE, CSRF_FIELD, CSRF_HEADER, FORM_FETCH_HEADER, GUARD_FIELD, POW_FIELD, SUBMISSION_FIELD };

export interface ActionContext {
  user?: (Actor & { id?: string }) | null;
  tenant?: TenantScope;
  /** The verified session — needed for `stepUp` (its `authAt` / `amr`). */
  session?: StepUpSession | null;
  /**
   * The client IP, resolved through `trustedProxies` (`req.ip` in a route
   * handler). Guarded forms (`protect`) rate-limit and lock out per IP.
   */
  ip?: string;
}

export type ActionResult<R> =
  | { ok: true; data: R; revalidate: string[]; nextToken?: string; nextGuard?: FormGuard }
  | { ok: false; status: number; error: string; errors?: ValidationErrors; values?: Record<string, string>; nextToken?: string; nextGuard?: FormGuard; stepUp?: true; retryAfterMs?: number };

export interface ActionDefinition<S extends AnySchema | undefined, R, P extends string> {
  name: string;
  input?: S;
  permission?: P;
  permissions?: Permissions<P>;
  /** Query-cache tags to invalidate on success, e.g. `['orders']`. */
  revalidate?: string[];
  /**
   * ROADMAP-2 goal 156: one-time, expiring submission tokens. Every HTTP
   * submission must carry a token from `issueToken()` (rendered by `<Form
   * submissionToken>`); a token is accepted once, for this action only, until
   * it expires. A replayed post gets 409. Success results carry `nextToken`.
   */
  replay?: ReplayProtection;
  /**
   * ROADMAP-2 goal 141: require a recent passkey/TOTP (`ctx.session.authAt`
   * / `amr`). A stale session gets 401 with `stepUp: true`.
   */
  stepUp?: StepUpPolicy | true;
  /**
   * ROADMAP-2 goal 157: a destructive action. Every HTTP submission must
   * carry `_confirm` equal to this phrase (rendered by `<ConfirmAction>`),
   * and a submission from a framed page (`Sec-Fetch-Dest: iframe|frame|
   * embed|object`) is refused, so a clickjacked click cannot confirm it.
   */
  confirm?: string;
  /**
   * Hardened form (form-guard.ts): rate limits and lockouts per IP and
   * account, a signed single-use form token bound to the browser, the user
   * and the form's fields, a honeypot, a minimum fill time, adaptive proof of
   * work, and refusal of any field the form was not issued for. Every
   * refusal returns the same generic error; the audit log records why.
   * Render the guard with `<Form guard={await myAction.issueGuard(…)}>`, and
   * pass `ip: req.ip` in the context. Replaces `replay`.
   */
  protect?: FormProtection | ProtectPreset | true;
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

export interface ReplayStore {
  /** Records `id` as used until `expiresAt`; resolves false when it was already used. */
  consume(id: string, expiresAt: number): boolean | Promise<boolean>;
}

export interface ReplayProtection {
  /** HMAC key; defaults to `PLEDGE_SECRET` / `SESSION_SECRET`, else a per-process key. Share it across instances. */
  secret?: string;
  /** Token lifetime (default 2 h). */
  ttlMs?: number;
  /** Used-token store; the default is in memory (one instance). Use a shared store when `instances > 1`. */
  store?: ReplayStore;
  now?: () => number;
}

/** In-memory used-token store, pruned of expired ids. */
export function memoryReplayStore(max = 100_000): ReplayStore {
  const used = new Map<string, number>();
  return {
    consume(id, expiresAt) {
      const now = Date.now();
      if (used.size >= max) for (const [k, exp] of used) if (exp < now) used.delete(k);
      if (used.has(id)) return false;
      if (used.size >= max) used.delete(used.keys().next().value as string);
      used.set(id, expiresAt);
      return true;
    },
  };
}

let processKey: string | null = null;
function replaySecret(opt?: string): string {
  const env = typeof process !== 'undefined' ? process.env.PLEDGE_SECRET ?? process.env.SESSION_SECRET : undefined;
  return opt ?? env ?? (processKey ??= randomBytes(32).toString('hex'));
}

function tokenMac(secret: string, actionName: string, id: string, exp: number): string {
  return createHmac('sha256', secret).update(`pledge-action-token|${actionName}|${id}|${exp}`).digest('base64url');
}

/** Issues a one-time submission token for `actionName`: `<id>.<expiry>.<mac>`. */
export function issueActionToken(actionName: string, opts: ReplayProtection = {}): string {
  const now = (opts.now ?? Date.now)();
  const id = randomBytes(16).toString('base64url');
  const exp = now + (opts.ttlMs ?? 2 * 60 * 60_000);
  return `${id}.${exp}.${tokenMac(replaySecret(opts.secret), actionName, id, exp)}`;
}

/** Checks signature, action binding and expiry (not single use). */
export function verifyActionToken(actionName: string, token: unknown, opts: ReplayProtection = {}): { id: string; exp: number } | null {
  if (typeof token !== 'string' || token.length > 200) return null;
  const [id, expRaw, mac, extra] = token.split('.');
  if (!id || !expRaw || !mac || extra !== undefined || !/^\d{1,16}$/.test(expRaw)) return null;
  const exp = Number(expRaw);
  if (exp <= (opts.now ?? Date.now)()) return null;
  const want = Buffer.from(tokenMac(replaySecret(opts.secret), actionName, id, exp));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return { id, exp };
}

export interface Action<S extends AnySchema | undefined, R> {
  readonly name: string;
  readonly revalidate: readonly string[];
  /** One-time submission token (only meaningful with `replay`). */
  issueToken(): string;
  /** A guard for `<Form guard>` (only for actions declared with `protect`). */
  issueGuard(input: IssueGuardInput): Promise<FormGuard>;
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
  return validateCsrfToken(readCsrfCookie(parseCookies(request.headers.get('cookie')), new URL(request.url)), submitted);
}

export function issueCsrfToken(request?: Request): { token: string; setCookie: string } {
  const token = generateCsrfToken();
  // `__Host-pledge_csrf` whenever the cookie is Secure (goal 53). Without the
  // request, Secure (and the prefix) follow NODE_ENV=production.
  const secure = request ? csrfCookieSecure(new URL(request.url)) : undefined;
  return { token, setCookie: csrfCookie(token, { secure }) };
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

const NOT_VALUES = new Set([CSRF_FIELD, SUBMISSION_FIELD, GUARD_FIELD, POW_FIELD]);

function formValues(data: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of data.entries()) {
    if (typeof v === 'string' && !NOT_VALUES.has(k)) out[k] = v;
  }
  return out;
}

/** FormData / URLSearchParams, also from another realm (a test DOM, a worker). */
function isFormLike(raw: unknown): raw is FormData | URLSearchParams {
  if (raw instanceof FormData || raw instanceof URLSearchParams) return true;
  const r = raw as { getAll?: unknown; entries?: unknown; append?: unknown } | null;
  return !!r && typeof r === 'object' && typeof r.getAll === 'function' && typeof r.entries === 'function' && typeof r.append === 'function';
}

/** `Sec-Fetch-Dest` values of requests made from a framed document (Fetch Metadata). */
const FRAMED_DEST = new Set(['iframe', 'frame', 'embed', 'object']);

export function action<S extends AnySchema | undefined, R, P extends string = string>(
  def: ActionDefinition<S, R, P>,
  handler: (input: ActionInput<S>, ctx: ActionContext) => Promise<R> | R,
): Action<S, R> {
  if (def.permission && !def.permissions) {
    throw new Error(`action(${def.name}): "permission" needs "permissions" (definePermissions result)`);
  }
  if (def.protect && def.replay) {
    throw new Error(`action(${def.name}): "protect" already includes single-use tokens; remove "replay"`);
  }
  const guard = new SubmissionGuard();
  const protection = def.protect ? resolveProtection(def.protect) : null;
  // Top-level fields a guarded form may post: the schema's, minus generated ones.
  const schemaFields = def.input ? def.input.fieldNames.filter((k: string) => !def.input!.fields[k].config.generated) : [];
  const replay = def.replay ? { ...def.replay, store: def.replay.store ?? memoryReplayStore() } : null;
  const revalidate = [...(def.revalidate ?? [])];
  const auditOpts = def.audit === false ? null : def.audit ?? {};
  const pii = def.input?.piiFields ?? [];

  /** The input of a refused call, so its audit entry can name the target. */
  function wanted(raw: unknown): ActionInput<S> | undefined {
    if (!def.input || !auditOpts || !auditOpts.target) return undefined;
    try {
      const parsed = isFormLike(raw) ? def.input.parseForm(raw) : def.input.parse(raw);
      return parsed.ok ? (parsed.value as ActionInput<S>) : undefined;
    } catch {
      return undefined;
    }
  }

  async function audit(
    outcome: 'success' | 'denied' | 'invalid' | 'error',
    ctx: ActionContext,
    input: ActionInput<S> | undefined,
    before: Record<string, unknown> | null | undefined,
    result?: R,
    meta?: Record<string, unknown>,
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
      try {
        target = auditOpts.target(input, undefined);
      } catch {
        // Written for a result, which a refused call has not: the entry goes without.
      }
    }
    await log.record({
      actor: ctx.user?.id ?? null,
      tenant: ctx.tenant?.tenantId,
      action: def.name,
      target,
      outcome,
      diff,
      pii,
      ...(meta ? { meta } : {}),
    });
  }

  // ROADMAP-2 goal 183: every run is a span (the outcome as a status code,
  // never the input).
  function execute(raw: unknown, ctx: ActionContext, values?: Record<string, string>): Promise<ActionResult<R>> {
    return traceSpan(`action ${def.name}`, { 'pledge.action': def.name }, async () => executeInner(raw, ctx, values));
  }

  async function executeInner(raw: unknown, ctx: ActionContext, values?: Record<string, string>): Promise<ActionResult<R>> {
    if (def.permission && def.permissions) {
      recordAccessCheck('session', !!ctx.user);
      if (ctx.user) recordAccessCheck('permission', def.permissions.can(ctx.user, def.permission), def.permission);
      if (!ctx.user) {
        await audit('denied', ctx, wanted(raw), undefined);
        return { ok: false, status: 401, error: 'Unauthorized' };
      }
      if (!def.permissions.can(ctx.user, def.permission)) {
        await audit('denied', ctx, wanted(raw), undefined);
        return { ok: false, status: 403, error: 'Forbidden' };
      }
    }
    if (def.stepUp) {
      const check = checkStepUp(ctx.session, def.stepUp === true ? {} : def.stepUp);
      if (!check.ok) {
        await audit('denied', ctx, wanted(raw), undefined);
        return { ok: false, status: 401, error: check.error, stepUp: true };
      }
    }
    let input: ActionInput<S>;
    if (def.input) {
      const parsed = isFormLike(raw) ? def.input.parseForm(raw) : def.input.parse(raw);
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
      if (e instanceof ValidationError) {
        await audit('invalid', ctx, input, before);
        // The sender gets reasons for what they sent; a column the app fills itself is for the log.
        const sent = Object.entries(e.errors).filter(([path]) => !def.input || schemaFields.includes(path.split('.')[0]));
        if (sent.length < Object.keys(e.errors).length) {
          console.error(`[pledgestack] action "${def.name}": the row was refused: ${Object.entries(e.errors).map(([path, why]) => `${path}: ${why}`).join('; ')}`);
        }
        return { ok: false, status: 422, error: e.message, errors: Object.fromEntries(sent), values };
      }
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
    issueToken: () => issueActionToken(def.name, def.replay ?? {}),
    issueGuard(input) {
      if (!protection) throw new Error(`action(${def.name}): issueGuard() needs "protect" on the action`);
      return issueGuard(protection, def.name, schemaFields, input);
    },
    run: (input, ctx = {}) => execute(input, ctx),
    async handleRequest(request, ctx = {}) {
      if (request.method !== 'POST') return { ok: false, status: 405, error: 'Method Not Allowed' };
      const len = Number(request.headers.get('content-length') ?? '0');
      if (len > MAX_FORM_BYTES) return { ok: false, status: 413, error: 'Payload Too Large' };
      const type = request.headers.get('content-type') ?? '';
      let body: unknown;
      let submitted: string | undefined;
      let confirmed: string | undefined;
      let csrf: string | undefined = request.headers.get(CSRF_HEADER) ?? undefined;
      let values: Record<string, string> | undefined;
      let posted: string[] = [];
      let readField: (name: string) => string | undefined = () => undefined;
      try {
        if (type.includes('application/json')) {
          // Byte-limited read: Content-Length can be absent (chunked) or lie.
          body = await readLimitedBody(request, MAX_FORM_BYTES, (r) => r.json());
          if (body && typeof body === 'object') {
            const b = body as Record<string, unknown>;
            if (typeof b[CSRF_FIELD] === 'string') csrf ??= b[CSRF_FIELD] as string;
            if (typeof b[SUBMISSION_FIELD] === 'string') submitted = b[SUBMISSION_FIELD] as string;
            if (typeof b[CONFIRM_FIELD] === 'string') confirmed = b[CONFIRM_FIELD] as string;
            posted = Object.keys(b);
            readField = (name) => (typeof b[name] === 'string' ? (b[name] as string) : undefined);
          }
        } else {
          const data = await readLimitedBody(request, MAX_FORM_BYTES, (r) => r.formData());
          const c = data.get(CSRF_FIELD);
          if (typeof c === 'string') csrf ??= c;
          const s = data.get(SUBMISSION_FIELD);
          if (typeof s === 'string') submitted = s;
          const cf = data.get(CONFIRM_FIELD);
          if (typeof cf === 'string') confirmed = cf;
          values = formValues(data);
          posted = [...new Set(data.keys())];
          readField = (name) => {
            const v = data.get(name);
            return typeof v === 'string' ? v : undefined;
          };
          // Never echo PII back into a re-rendered form's markup by default.
          for (const k of pii) delete values[k];
          body = data;
        }
      } catch (e) {
        if (e instanceof BodyTooLargeError) return { ok: false, status: 413, error: 'Payload Too Large' };
        return { ok: false, status: 400, error: 'Malformed body' };
      }
      const cookies = parseCookies(request.headers.get('cookie'));
      const csrfCookie = readCsrfCookie(cookies, new URL(request.url));
      let guarded: { fields: string[] } | null = null;
      if (protection) {
        const check = await checkGuard(protection, {
          action: def.name,
          token: readField(GUARD_FIELD),
          csrfCookie,
          userId: ctx.user?.id,
          ip: ctx.ip,
          postedFields: posted,
          readField,
        });
        if (!check.ok) {
          await audit('denied', ctx, undefined, undefined, undefined, { guard: check.reason, ip: ctx.ip });
          return check.status === 429
            ? { ok: false, status: 429, error: RATE_LIMIT_ERROR, retryAfterMs: check.retryAfterMs }
            : { ok: false, status: 403, error: GUARD_ERROR };
        }
        guarded = { fields: check.payload.f };
        if (values) delete values[honeypotName(check.payload.f)];
      }
      if (!validateCsrfToken(csrfCookie, csrf)) {
        await audit('denied', ctx, undefined, undefined);
        return { ok: false, status: 403, error: 'Invalid CSRF token' };
      }
      if (def.confirm !== undefined) {
        if (FRAMED_DEST.has((request.headers.get('sec-fetch-dest') ?? '').toLowerCase())) {
          await audit('denied', ctx, undefined, undefined);
          return { ok: false, status: 403, error: 'This action cannot be confirmed from inside a frame.' };
        }
        if (confirmed?.trim() !== def.confirm) {
          return { ok: false, status: 428, error: `Type "${def.confirm}" to confirm.`, errors: { [CONFIRM_FIELD]: `Type "${def.confirm}" to confirm.` } };
        }
      }
      if (protection && guarded) {
        const result = await execute(body, ctx, values);
        // Failed sign-ins and permission refusals feed lockouts and difficulty.
        if (!result.ok && (result.status === 401 || result.status === 403)) await recordFailure(protection, def.name, ctx.ip, ctx.user?.id);
        // The token is spent: hand out the next one for the same browser and form.
        const nextGuard = csrfCookie
          ? await issueGuard(protection, def.name, schemaFields, { csrfToken: csrfCookie, userId: ctx.user?.id, ip: ctx.ip, fields: guarded.fields })
          : undefined;
        return { ...result, nextGuard };
      }
      if (replay) {
        const tok = verifyActionToken(def.name, submitted, replay);
        if (!tok || !(await replay.store.consume(`${def.name}|${tok.id}`, tok.exp))) {
          await audit('denied', ctx, undefined, undefined);
          return { ok: false, status: 409, error: 'This form was already submitted or has expired. Reload the page and try again.' };
        }
        // A consumed token is gone even when validation fails: hand out the next one.
        return { ...(await execute(body, ctx, values)), nextToken: issueActionToken(def.name, replay) };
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
