import {
  PLEDGE_API_ROUTE,
  requestInput,
  safeValidate,
  type InputSchema,
  type ParseSchema,
  type PledgeRequest,
  type PledgeResponse,
  type SafeParseSchema,
  type UntrustedRequest,
} from 'pledgestack-shared';

export type ApiRouteHandler = (
  req: PledgeRequest,
) => Promise<PledgeResponse> | PledgeResponse;

/** The request inputs a route can declare a schema for (ROADMAP goal 40). */
export type ValidatedInputName = 'params' | 'query' | 'body' | 'headers' | 'cookies';

/** Per-input schemas: zod-like (`safeParse`/`parse`) or type-guard predicates. */
export type ApiValidateSpec = Partial<Record<ValidatedInputName, InputSchema<unknown>>>;

/** The value type a schema produces. */
export type SchemaOutput<S> =
  S extends SafeParseSchema<infer T> ? T
    : S extends ParseSchema<infer T> ? T
      : S extends (input: unknown) => input is infer T ? T
        : unknown;

/** Validated, typed inputs handed to a handler declared with `validate`. */
export type ValidatedInput<V extends ApiValidateSpec> = { readonly [K in keyof V]: SchemaOutput<V[K]> };

/**
 * A handler declared with `validate`. Its request is an `UntrustedRequest`
 * (ROADMAP-2 goal 139): the raw inputs are not on it, so the handler reads
 * the validated values from `input` (or validates more of `req.input`).
 */
export type ValidatedApiRouteHandler<V extends ApiValidateSpec> = (
  req: UntrustedRequest,
  input: ValidatedInput<V>,
) => Promise<PledgeResponse> | PledgeResponse;

export interface ApiRouteOptions<V extends ApiValidateSpec = ApiValidateSpec> {
  /**
   * Schemas for the untrusted request inputs (ROADMAP goal 40). Each declared
   * input is validated before the handler runs; the handler receives the
   * parsed, typed values as its second argument. A mismatch answers 400 with
   * `{ error: 'Invalid request', invalid: ['body'] }` — schema issues and
   * the offending values are never echoed back.
   */
  validate?: V;
  /** Rate limit configuration */
  rateLimit?: {
    windowMs: number;
    max: number;
  };
  /** Middleware to run before handler */
  middleware?: Array<(req: PledgeRequest) => Promise<PledgeResponse | null>>;
}

const INPUT_ORDER: readonly ValidatedInputName[] = ['params', 'query', 'headers', 'cookies', 'body'];

function invalidRequest(invalid: string[]): PledgeResponse {
  return {
    status: 400,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify({ error: 'Invalid request', invalid }),
  };
}

/**
 * Validates the declared inputs of `req`. Returns the typed values, or a
 * non-leaking 400 response naming only which inputs failed.
 */
export function validateRequestInput<V extends ApiValidateSpec>(
  req: PledgeRequest,
  spec: V,
): { ok: true; input: ValidatedInput<V> } | { ok: false; response: PledgeResponse } {
  const source = req.input ?? requestInput(req);
  const out: Record<string, unknown> = {};
  const invalid: string[] = [];
  for (const name of INPUT_ORDER) {
    const schema = spec[name];
    if (schema === undefined) continue;
    let r;
    try {
      r = safeValidate(schema, source[name]);
    } catch {
      // A throwing predicate is a failed validation, not a 500.
      r = { ok: false as const };
    }
    if (r.ok) out[name] = r.value;
    else invalid.push(name);
  }
  if (invalid.length) return { ok: false, response: invalidRequest(invalid) };
  return { ok: true, input: Object.freeze(out) as ValidatedInput<V> };
}

/** Sweep expired rate-limit buckets once the map reaches this size. */
const PRUNE_THRESHOLD = 1000;
/** Absolute upper bound on tracked rate-limit keys per route. */
const MAX_BUCKETS = 10_000;
/** Minimum gap between full expiry sweeps (keeps per-request cost O(1) amortized). */
const SWEEP_INTERVAL_MS = 1000;

export function defineApiRoute<V extends ApiValidateSpec>(
  handler: ValidatedApiRouteHandler<V>,
  options: ApiRouteOptions<V> & { validate: V },
): ApiRouteHandler;
export function defineApiRoute(handler: ApiRouteHandler, options?: ApiRouteOptions): ApiRouteHandler;
export function defineApiRoute(
  handler: ApiRouteHandler | ValidatedApiRouteHandler<ApiValidateSpec>,
  options?: ApiRouteOptions,
): ApiRouteHandler {
  // Tag the returned handler so the route dispatcher hands it a
  // PledgeRequest and converts the PledgeResponse it returns, instead of
  // treating it as a Web Request → Response handler.
  const fn = buildApiRoute(handler, options);
  if (!Object.prototype.hasOwnProperty.call(fn, PLEDGE_API_ROUTE)) Object.defineProperty(fn, PLEDGE_API_ROUTE, { value: true });
  return fn;
}

function buildApiRoute(
  handler: ApiRouteHandler | ValidatedApiRouteHandler<ApiValidateSpec>,
  options?: ApiRouteOptions,
): ApiRouteHandler {
  const spec = options?.validate;
  const run = (req: PledgeRequest): Promise<PledgeResponse> | PledgeResponse => {
    if (!spec) return (handler as ApiRouteHandler)(req);
    const v = validateRequestInput(req, spec);
    if (!v.ok) return v.response;
    // The raw fields stay on the runtime object for compatibility; the type
    // hides them. `input` is always present for the handler.
    if (!req.input) req.input = requestInput(req);
    return (handler as ValidatedApiRouteHandler<ApiValidateSpec>)(req as UntrustedRequest, v.input);
  };
  if (!options || (!options.middleware && !options.rateLimit)) {
    return spec ? run : (handler as ApiRouteHandler);
  }

  // Fixed-window rate-limit state, keyed by client identifier.
  const rlWindow = options.rateLimit;
  const buckets = new Map<string, { count: number; resetAt: number }>();
  let lastSweep = 0;
  let warnedMissingIp = false;

  return async (req: PledgeRequest): Promise<PledgeResponse> => {
    // Rate limiting (previously the whole options object was ignored, so
    // rateLimit/middleware never ran).
    if (rlWindow) {
      // Key only on the handler-resolved IP (which honors the trustedProxies
      // config). Raw X-Forwarded-For / X-Real-IP are client-controlled: a
      // fallback to them lets a client mint a fresh bucket per request.
      // Without an IP every request shares one 'unknown' bucket (fails safe).
      let key = req.ip;
      if (!key) {
        if (!warnedMissingIp) {
          warnedMissingIp = true;
          console.warn('[pledgestack] defineApiRoute rateLimit: request has no resolved ip; all such requests share one bucket. Configure trustedProxies or set req.ip.');
        }
        key = 'unknown';
      }
      const now = Date.now();
      // Sweep expired entries so long-running servers don't grow the map
      // unboundedly with keys that never return.
      if (buckets.size >= MAX_BUCKETS || (buckets.size >= PRUNE_THRESHOLD && now - lastSweep >= SWEEP_INTERVAL_MS)) {
        lastSweep = now;
        for (const [k, b] of buckets) {
          if (b.resetAt <= now) buckets.delete(k);
        }
        // Hard bound: if every remaining bucket is still live (a flood of
        // distinct client keys inside one window), evict oldest-inserted first
        // so memory can never exceed MAX_BUCKETS entries.
        while (buckets.size >= MAX_BUCKETS) {
          const oldest = buckets.keys().next();
          if (oldest.done) break;
          buckets.delete(oldest.value);
        }
      }
      const bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + rlWindow.windowMs });
      } else {
        bucket.count++;
        if (bucket.count > rlWindow.max) {
          const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
          return {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': String(retryAfter) },
            body: JSON.stringify({ error: 'Too Many Requests' }),
          };
        }
      }
    }

    // Middleware chain — the first middleware to return a response short-circuits.
    if (options.middleware) {
      for (const mw of options.middleware) {
        const result = await mw(req);
        if (result) return result;
      }
    }

    return run(req);
  };
}
