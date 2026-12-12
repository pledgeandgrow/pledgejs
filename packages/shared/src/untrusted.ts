/**
 * `Untrusted<T>` request inputs (ROADMAP goal 40, VISION "@tainted").
 *
 * Route params, search params, body, headers and cookies arrive as
 * `Untrusted<...>`: an opaque box whose contents cannot be read at the type
 * level (and are not the raw value at runtime) until they pass a schema
 * through `validate(schema, input)`.
 *
 * Schemas can be zod-like objects (`safeParse` or `parse`) or plain predicate
 * functions — no schema library is required.
 *
 * @example
 * export async function GET(req: PledgeRequest) {
 *   const { id } = validate(z.object({ id: z.string().uuid() }), req.input!.params);
 *   const page = validate((v): v is { page?: string } => typeof v === 'object', req.input!.query);
 * }
 */

import type { PledgeRequest } from './types';

const UNTRUSTED: unique symbol = Symbol.for('pledgestack.Untrusted');

/** An untrusted value of shape `T`. Read it only through `validate()`. */
export interface Untrusted<T = unknown> {
  readonly [UNTRUSTED]: { readonly __shape?: T };
}

interface Box {
  readonly [UNTRUSTED]: { readonly value: unknown };
}

/** Wraps a raw value as `Untrusted` (framework code wraps request inputs). */
export function untrusted<T>(value: T): Untrusted<T> {
  const box: Box = Object.freeze({
    [UNTRUSTED]: Object.freeze({ value }),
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

/** Anything `validate()` accepts as a schema. */
export type InputSchema<T> = SafeParseSchema<T> | ParseSchema<T> | PredicateSchema<T>;

/** Thrown by `validate()` when the input does not match the schema (HTTP 400). */
export class InputValidationError extends Error {
  readonly status = 400;
  constructor(message: string, readonly issues?: unknown) {
    super(message);
    this.name = 'InputValidationError';
  }
}

export type ValidationOutcome<T> = { ok: true; value: T } | { ok: false; error: InputValidationError };

/**
 * Validates an untrusted input against a schema; returns the parsed value or
 * `{ ok: false, error }`.
 */
export function safeValidate<T>(schema: InputSchema<T>, input: Untrusted<unknown>): ValidationOutcome<T> {
  const raw = unbox(input);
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
      return untrusted(req.params);
    },
    get query() {
      return untrusted(req.query);
    },
    get headers() {
      return untrusted(req.headers);
    },
    get cookies() {
      return untrusted(req.cookies);
    },
    get body() {
      return untrusted(req.body);
    },
  });
}
