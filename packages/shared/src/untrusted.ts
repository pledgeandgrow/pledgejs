/**
 * `Untrusted<T>` request inputs (ROADMAP goal 40, VISION "@tainted").
 *
 * Route params, search params, body, headers and cookies arrive as
 * `Untrusted<...>`: an opaque box whose contents cannot be read at the type
 * level (and are not the raw value at runtime) until they pass a schema
 * through `validate(schema, input)`.
 *
 * Schemas can be `pledgestack/kit` definitions (`defineSchema`, `f.*`,
 * `defineSearchParams`), zod-like objects (`safeParse` or `parse`) or plain
 * predicate functions — no schema library is required.
 *
 * @example
 * export async function GET(req: PledgeRequest) {
 *   const { id } = validate(z.object({ id: z.string().uuid() }), req.input!.params);
 *   const page = validate((v): v is { page?: string } => typeof v === 'object', req.input!.query);
 * }
 */

import { RAW_SEARCH } from './route-href';
import type { PledgeRequest } from './types';

const UNTRUSTED: unique symbol = Symbol.for('pledgestack.Untrusted');

/** An untrusted value of shape `T`. Read it only through `validate()`. */
export interface Untrusted<T = unknown> {
  readonly [UNTRUSTED]: { readonly __shape?: T };
}

/**
 * How the values inside a box were sent. `text`: params, search params,
 * headers, cookies and form posts, where every value is a string and a
 * number or a checkbox still has to be read from it. `json`: as typed.
 */
type InputEncoding = 'text' | 'json';

interface Box {
  readonly [UNTRUSTED]: { readonly value: unknown; readonly encoding: InputEncoding };
}

/**
 * Wraps a raw value as `Untrusted` (framework code wraps request inputs).
 * `'text'` for one that arrived as text, such as a form field: a schema then
 * reads the number or the checkbox from it.
 */
export function untrusted<T>(value: T, encoding: InputEncoding = 'json'): Untrusted<T> {
  const box: Box = Object.freeze({
    [UNTRUSTED]: Object.freeze({ value, encoding }),
    toString: () => '[Untrusted]',
    toJSON: () => '[Untrusted]',
  });
  return box as unknown as Untrusted<T>;
}

/** True when `value` is an `Untrusted` box. */
export function isUntrusted(value: unknown): value is Untrusted<unknown> {
  return typeof value === 'object' && value !== null && UNTRUSTED in value;
}

function unbox(input: unknown): unknown {
  return isUntrusted(input) ? (input as unknown as Box)[UNTRUSTED].value : input;
}

/** zod/valibot/arktype-style schema with `safeParse`. */
export interface SafeParseSchema<T> {
  safeParse(input: unknown): { success: true; data: T } | { success: false; error: unknown };
}
/** Schema with a throwing `parse`. */
export interface ParseSchema<T> {
  parse(input: unknown): T;
}
/** Type-guard predicate (or a plain boolean predicate — then pass `T` explicitly). */
export type PredicateSchema<T> = ((input: unknown) => input is T) | ((input: unknown) => boolean);


/** What a `pledgestack/kit` schema answers: it reports a mismatch, it does not throw. */
export type CheckedResult<T> = { ok: true; value: T } | { ok: false; errors: unknown };
/** A `defineSchema()` definition of `pledgestack/kit`. */
export interface FormSchema<T> {
  parse(input: unknown): CheckedResult<T>;
  parseForm(data: FormData | URLSearchParams | Record<string, string | undefined>): CheckedResult<T>;
}
/** One field of `pledgestack/kit` (`f.int()`). */
export interface FieldSchema<T> {
  check(raw: unknown): { ok: true; value: T } | { ok: false; error: string };
  checkString(raw: string | undefined): { ok: true; value: T } | { ok: false; error: string };
}
/** A `defineSearchParams()` definition of `pledgestack/kit`. */
export interface SearchParamsSchema<T> {
  readonly spec: object;
  validate(input: string | Record<string, string | string[] | undefined>): { ok: true; value: T } | { ok: false; issues: unknown };
}
/** The definitions of `pledgestack/kit`. */
export type KitSchema<T> = FormSchema<T> | FieldSchema<T> | SearchParamsSchema<T>;

/** Anything `validate()` accepts as a schema. */
export type InputSchema<T> = KitSchema<T> | SafeParseSchema<T> | ParseSchema<T> | PredicateSchema<T>;

/** The type of the value a schema gives. */
export type SchemaOutput<S> =
  S extends { parseForm(...args: never[]): CheckedResult<infer T> } ? T
    : S extends { checkString(...args: never[]): { ok: true; value: infer T } | { ok: false; error: string } } ? T
      : S extends { validate(...args: never[]): { ok: true; value: infer T } | { ok: false; issues: unknown } } ? T
        : S extends SafeParseSchema<infer T> ? T
          : S extends ParseSchema<infer T> ? T
            : S extends (input: unknown) => input is infer T ? T
              : unknown;

/** Thrown by `validate()` when the input does not match the schema (HTTP 400). */
export class InputValidationError extends Error {
  readonly status = 400;
  constructor(message: string, readonly issues?: unknown) {
    super(message);
    this.name = 'InputValidationError';
  }
}

export type ValidationOutcome<T> = { ok: true; value: T } | { ok: false; error: InputValidationError };

/** `input` is a form body, or a record made from one or from a query string. */
const FORM_VALUES: unique symbol = Symbol.for('pledgestack.formValues');

/** Marks a parsed form post, whose values are all text (`{ quantity: '2' }`). */
export function markFormValues<T extends object>(record: T): T {
  Object.defineProperty(record, FORM_VALUES, { value: true, enumerable: false, configurable: true });
  return record;
}

function isText(input: unknown, raw: unknown): boolean {
  if (isUntrusted(input) && (input as unknown as Box)[UNTRUSTED].encoding === 'text') return true;
  if (typeof raw !== 'object' || raw === null) return false;
  return (raw as Record<symbol, unknown>)[FORM_VALUES] === true
    || (typeof FormData !== 'undefined' && raw instanceof FormData)
    || raw instanceof URLSearchParams;
}

const has = (schema: unknown, method: string): boolean => typeof (schema as Record<string, unknown> | null)?.[method] === 'function';

/**
 * The definitions of `pledgestack/kit` report a mismatch in their result
 * instead of throwing. Taken for a schema that throws, `{ ok: false }` would
 * pass as the checked value and no input would ever be refused.
 */
function checkWithKit<T>(schema: unknown, input: unknown, raw: unknown): ValidationOutcome<T> | null {
  let r: { ok: boolean; value?: unknown; errors?: unknown; error?: unknown; issues?: unknown };
  if (has(schema, 'parseForm') && has(schema, 'parse')) {
    const form = schema as FormSchema<T>;
    r = isText(input, raw) && typeof raw === 'object' ? form.parseForm((raw ?? {}) as Record<string, string>) : form.parse(raw);
  } else if (has(schema, 'checkString') && has(schema, 'check')) {
    const field = schema as FieldSchema<T>;
    r = isText(input, raw) && (typeof raw === 'string' || raw == null) ? field.checkString(raw ?? undefined) : field.check(raw);
  } else if (has(schema, 'validate') && typeof (schema as { spec?: unknown }).spec === 'object') {
    // The whole query string when there is one: `?tag=a&tag=b` keeps both.
    const search = (raw as Record<symbol, unknown> | null | undefined)?.[RAW_SEARCH];
    r = (schema as SearchParamsSchema<T>).validate(typeof search === 'string' ? search : (raw ?? {}) as Record<string, string>);
  } else return null;
  return r.ok ? { ok: true, value: r.value as T } : { ok: false, error: new InputValidationError('Invalid input', r.errors ?? r.error ?? r.issues) };
}

/**
 * Validates an untrusted input against a schema; returns the parsed value or
 * `{ ok: false, error }`.
 */
export function safeValidate<T>(schema: KitSchema<T>, input: Untrusted<unknown>): ValidationOutcome<T>;
export function safeValidate<T>(schema: InputSchema<T>, input: Untrusted<unknown>): ValidationOutcome<T>;
export function safeValidate<T>(schema: InputSchema<T>, input: Untrusted<unknown>): ValidationOutcome<T> {
  const raw = unbox(input);
  const checked = typeof schema === 'function' ? null : checkWithKit<T>(schema, input, raw);
  if (checked) return checked;
  if (typeof schema === 'function') {
    return schema(raw)
      ? { ok: true, value: raw as T }
      : { ok: false, error: new InputValidationError('Invalid input') };
  }
  if (schema && typeof (schema as SafeParseSchema<T>).safeParse === 'function') {
    const r = (schema as SafeParseSchema<T>).safeParse(raw);
    return r.success
      ? { ok: true, value: r.data }
      : { ok: false, error: new InputValidationError('Invalid input', r.error) };
  }
  if (schema && typeof (schema as ParseSchema<T>).parse === 'function') {
    try {
      return { ok: true, value: (schema as ParseSchema<T>).parse(raw) };
    } catch (err) {
      return { ok: false, error: new InputValidationError('Invalid input', err) };
    }
  }
  throw new TypeError('validate: schema must have safeParse/parse or be a predicate function');
}

/**
 * Validates an untrusted input against a schema and returns the typed value.
 * Throws `InputValidationError` (status 400) on mismatch.
 */
export function validate<T>(schema: KitSchema<T>, input: Untrusted<unknown>): T;
export function validate<T>(schema: InputSchema<T>, input: Untrusted<unknown>): T;
export function validate<T>(schema: InputSchema<T>, input: Untrusted<unknown>): T {
  const r = safeValidate(schema, input);
  if (!r.ok) throw r.error;
  return r.value;
}

/**
 * Escape hatch: read an untrusted value without a schema. Listed by
 * `pledge audit`; needs a `// SAFETY:` comment.
 */
export function unsafeUnwrap<T>(input: Untrusted<T>, justification: string): T {
  if (typeof justification !== 'string' || justification.trim().length === 0) {
    throw new TypeError('unsafeUnwrap: a non-empty justification is required');
  }
  return unbox(input) as T;
}

/** The request inputs a route handler, loader or action receives, all untrusted. */
export interface RequestInput {
  readonly params: Untrusted<Record<string, string>>;
  readonly query: Untrusted<Record<string, string>>;
  readonly headers: Untrusted<Record<string, string>>;
  readonly cookies: Untrusted<Record<string, string>>;
  readonly body: Untrusted<unknown>;
}

/** The raw, unvalidated fields of `PledgeRequest` (deprecated there). */
export type RawRequestInputName = 'params' | 'query' | 'headers' | 'cookies' | 'body';

/**
 * A request whose inputs can only be read through `validate()` (ROADMAP-2
 * goal 139): the raw `params`, `query`, `headers`, `cookies` and `body`
 * fields are absent from the type, and `input` holds them as `Untrusted`.
 * Annotate a handler's request with it (`(req: UntrustedRequest) => …`);
 * `defineApiRoute(handler, { validate })` hands its handler one. The
 * `pledge/no-unvalidated-input` lint rule reports the same reads in
 * handlers typed with the looser `PledgeRequest`.
 */
export type UntrustedRequest = Omit<PledgeRequest, RawRequestInputName | 'input'> & {
  readonly input: RequestInput;
};

/**
 * Builds the `Untrusted` view of a request. Getters read the request at
 * access time, so params filled in after routing are seen.
 */
export function requestInput(req: Pick<PledgeRequest, 'params' | 'query' | 'headers' | 'cookies' | 'body'>): RequestInput {
  return Object.freeze({
    get params() {
      return untrusted(rawRequest(req).params, 'text');
    },
    get query() {
      return untrusted(rawRequest(req).query, 'text');
    },
    get headers() {
      return untrusted(rawRequest(req).headers, 'text');
    },
    get cookies() {
      return untrusted(rawRequest(req).cookies, 'text');
    },
    get body() {
      return untrusted(rawRequest(req).body);
    },
  });
}

// ── Raw input under `security: 'strict'` (ROADMAP-5 goal 525) ─────────────

/** What reading a raw request input does: nothing special, a warning in dev, or an error. */
export type RawInputPolicy = 'allow' | 'warn' | 'refuse';

const RAW_REQUEST: unique symbol = Symbol.for('pledgestack.rawRequest');
const RAW_INPUT_NAMES: readonly RawRequestInputName[] = ['params', 'query', 'headers', 'cookies', 'body'];

/** Thrown when app code reads an unchecked request input under `security: 'strict'`. */
export class RawInputError extends Error {
  constructor(what: string, instead: string) {
    super(`${what} gives unchecked request input, which security: 'strict' does not allow. Read it with ${instead}.`);
    this.name = 'RawInputError';
  }
}

const warnedRawInput = new Set<string>();

/**
 * Applies the policy to one read of raw input. `where` (the route) keeps the
 * warning to one per place.
 */
export function onRawInput(policy: RawInputPolicy | undefined, what: string, instead: string, where = ''): void {
  if (policy === 'refuse') throw new RawInputError(what, instead);
  if (policy !== 'warn') return;
  const key = `${what}|${where}`;
  if (warnedRawInput.has(key)) return;
  if (warnedRawInput.size >= 500) warnedRawInput.clear();
  warnedRawInput.add(key);
  console.warn(`[pledgestack] Deprecated: ${what}${where ? ` in ${where}` : ''} gives unchecked request input. Read it with ${instead}. Under security: 'strict' this is an error.`);
}

/**
 * The request as app code sees it: the same object, with `params`, `query`,
 * `headers`, `cookies` and `body` behind the policy. Everything else reads
 * and writes the real request. With `allow` it is the request itself.
 */
export function guardRequest(req: PledgeRequest, policy: RawInputPolicy | undefined, where = ''): PledgeRequest {
  if (policy !== 'refuse' && policy !== 'warn') return req;
  const raw = rawRequest(req);
  const view = Object.create(raw) as PledgeRequest;
  for (const name of Object.keys(raw)) {
    const isRaw = (RAW_INPUT_NAMES as readonly string[]).includes(name);
    Object.defineProperty(view, name, {
      get: () => {
        if (isRaw) onRawInput(policy, `req.${name}`, `validate(schema, req.input.${name})`, where);
        return (raw as unknown as Record<string, unknown>)[name];
      },
      set: (value: unknown) => {
        (raw as unknown as Record<string, unknown>)[name] = value;
      },
      // Copying or logging a request does not read its input under `strict`.
      enumerable: !(isRaw && policy === 'refuse'),
      configurable: true,
    });
  }
  Object.defineProperty(view, RAW_REQUEST, { value: raw });
  return view;
}

/**
 * The request behind a guarded one, for the framework's own checks (session
 * and CSRF cookies, the client's TLS version). App code reads
 * `validate(schema, req.input.x)`; `unsafeUnwrap()` is the escape hatch.
 */
export function rawRequest<T extends object>(req: T): T {
  return ((req as Record<symbol, unknown>)[RAW_REQUEST] as T | undefined) ?? req;
}
