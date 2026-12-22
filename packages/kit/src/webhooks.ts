/**
 * Webhooks (ROADMAP goal 72): `webhook('stripe', handler, { secret })`.
 *
 * - Signature verification over the raw body (Stripe's `t=…,v1=…`
 *   HMAC-SHA256 scheme, or a generic `x-webhook-signature` HMAC scheme).
 * - Replay protection: the signed timestamp must be within `toleranceSeconds`.
 * - Idempotency: each event id is claimed in a pluggable store before the
 *   handler runs, so a redelivered event is acknowledged without running
 *   twice; a failed handler releases the claim so the provider's retry works.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { recordAccessCheck } from 'pledgestack-shared';
import { readLimitedBody, BodyTooLargeError } from 'pledgestack-shared/limited-body';

export interface IdempotencyStore {
  /** Atomically claims `id`; false when it was already claimed/processed. */
  claim(id: string, ttlSeconds: number): Promise<boolean>;
  release(id: string): Promise<void>;
}

export function memoryIdempotencyStore(now: () => number = Date.now): IdempotencyStore & { size(): number } {
  const seen = new Map<string, number>();
  return {
    async claim(id, ttlSeconds) {
      const t = now();
      const exp = seen.get(id);
      if (exp !== undefined && exp > t) return false;
      seen.set(id, t + ttlSeconds * 1000);
      if (seen.size > 100_000) for (const [k, e] of seen) if (e <= t) seen.delete(k);
      return true;
    },
    async release(id) {
      seen.delete(id);
    },
    size: () => seen.size,
  };
}

export interface WebhookEvent<T = unknown> {
  id: string;
  type: string;
  payload: T;
  timestamp: number;
}

export interface WebhookScheme {
  /** Verifies the request; returns the signed timestamp (seconds) or throws. */
  verify(rawBody: string, headers: Headers, secret: string): number;
  /** Extracts `{ id, type }` from the verified payload. */
  identify(payload: unknown, headers: Headers): { id: string; type: string };
}

export class WebhookError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'WebhookError';
    this.status = status;
  }
}

function hmacHex(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data, 'utf8').digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

const ID_RE = /^[A-Za-z0-9_.:-]{1,255}$/;

export const stripeScheme: WebhookScheme = {
  verify(rawBody, headers, secret) {
    const header = headers.get('stripe-signature');
    if (!header) throw new WebhookError('missing Stripe-Signature header');
    let t: number | undefined;
    const v1: string[] = [];
    for (const part of header.split(',')) {
      const [k, v] = part.split('=', 2).map((s) => s.trim());
      if (k === 't' && /^\d{1,12}$/.test(v ?? '')) t = Number(v);
      else if (k === 'v1' && /^[a-f0-9]{64}$/.test(v ?? '')) v1.push(v);
    }
    if (t === undefined || v1.length === 0) throw new WebhookError('malformed Stripe-Signature header');
    const expected = hmacHex(secret, `${t}.${rawBody}`);
    if (!v1.some((s) => safeEqualHex(s, expected))) throw new WebhookError('invalid signature', 401);
    return t;
  },
  identify(payload) {
    const p = payload as { id?: unknown; type?: unknown };
    if (typeof p?.id !== 'string' || !ID_RE.test(p.id)) throw new WebhookError('event has no valid id');
    return { id: p.id, type: typeof p.type === 'string' ? p.type : 'unknown' };
  },
};

/**
 * Generic scheme: `x-webhook-id`, `x-webhook-timestamp` (unix seconds) and
 * `x-webhook-signature: sha256=<hex HMAC of "<id>.<timestamp>.<body>">`.
 */
export const genericHmacScheme: WebhookScheme = {
  verify(rawBody, headers, secret) {
    const id = headers.get('x-webhook-id') ?? '';
    const ts = headers.get('x-webhook-timestamp') ?? '';
    const sig = headers.get('x-webhook-signature') ?? '';
    if (!ID_RE.test(id) || !/^\d{1,12}$/.test(ts) || !sig.startsWith('sha256=')) {
      throw new WebhookError('missing or malformed webhook signature headers');
    }
    if (!safeEqualHex(sig.slice(7), hmacHex(secret, `${id}.${ts}.${rawBody}`))) throw new WebhookError('invalid signature', 401);
    return Number(ts);
  },
  identify(payload, headers) {
    const p = payload as { type?: unknown };
    return { id: headers.get('x-webhook-id')!, type: typeof p?.type === 'string' ? p.type : 'unknown' };
  },
};

const SCHEMES: Record<string, WebhookScheme> = { stripe: stripeScheme, generic: genericHmacScheme };

export interface WebhookOptions {
  secret: string;
  /** Maximum clock skew / replay window in seconds (default 300). */
  toleranceSeconds?: number;
  store?: IdempotencyStore;
  /** How long processed ids are remembered (default 7 days). */
  idempotencyTtlSeconds?: number;
  /** Max raw body size (default 1 MiB). */
  maxBytes?: number;
  now?: () => number;
  /**
   * Called with any error that is not a `WebhookError` (a handler crash, a
   * store outage) before the 500 is returned. Default: `console.error`.
   */
  onError?: (error: unknown) => void;
}

/**
 * Builds a webhook endpoint handler. Returns 200 on success (and for
 * duplicates, with `{ duplicate: true }`), 400/401 for bad signatures,
 * 500 when the handler throws (so the provider retries).
 */
export function webhook<T = unknown>(
  provider: 'stripe' | 'generic' | WebhookScheme,
  handler: (event: WebhookEvent<T>) => Promise<void> | void,
  options: WebhookOptions,
): (request: Request) => Promise<Response> {
  const scheme = typeof provider === 'string' ? SCHEMES[provider] : provider;
  if (!scheme) throw new Error(`unknown webhook provider ${String(provider)}`);
  if (!options.secret) throw new Error('webhook: a signing secret is required');
  const tolerance = options.toleranceSeconds ?? 300;
  const store = options.store ?? memoryIdempotencyStore();
  const ttl = options.idempotencyTtlSeconds ?? 7 * 24 * 3600;
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  const now = options.now ?? Date.now;
  const onError = options.onError ?? ((e: unknown) => console.error('[pledgestack] webhook handler failed:', e));

  return async (request) => {
    try {
      if (request.method !== 'POST') throw new WebhookError('method not allowed', 405);
      if (Number(request.headers.get('content-length') ?? 0) > maxBytes) throw new WebhookError('payload too large', 413);
      // Byte-limited read: a chunked body has no Content-Length to check.
      let raw: string;
      try {
        raw = await readLimitedBody(request, maxBytes, (r) => r.text());
      } catch (e) {
        if (e instanceof BodyTooLargeError) throw new WebhookError('payload too large', 413);
        throw e;
      }
      if (Buffer.byteLength(raw) > maxBytes) throw new WebhookError('payload too large', 413);
      let timestamp: number;
      try {
        timestamp = scheme.verify(raw, request.headers, options.secret);
        recordAccessCheck('signature', true);
      } catch (e) {
        recordAccessCheck('signature', false);
        throw e;
      }
      if (Math.abs(Math.floor(now() / 1000) - timestamp) > tolerance) {
        throw new WebhookError('timestamp outside the tolerance window (possible replay)', 401);
      }
      let payload: unknown;
      try { payload = JSON.parse(raw); } catch { throw new WebhookError('body is not JSON'); }
      const { id, type } = scheme.identify(payload, request.headers);
      if (!(await store.claim(id, ttl))) return Response.json({ received: true, duplicate: true });
      try {
        await handler({ id, type, payload: payload as T, timestamp });
      } catch (e) {
        await store.release(id);
        throw e;
      }
      return Response.json({ received: true });
    } catch (e) {
      if (e instanceof WebhookError) return Response.json({ error: e.message }, { status: e.status });
      try {
        onError(e);
      } catch {
        // A failing logger must not turn the 500 into an unhandled rejection.
      }
      return Response.json({ error: 'webhook handler failed' }, { status: 500 });
    }
  };
}

/** Builds a Stripe-format signature header — for tests and local tooling. */
export function stripeSignatureHeader(rawBody: string, secret: string, timestampSeconds: number): string {
  return `t=${timestampSeconds},v1=${hmacHex(secret, `${timestampSeconds}.${rawBody}`)}`;
}

/** Builds generic-scheme headers — for tests and for signing outgoing webhooks. */
export function genericSignatureHeaders(id: string, rawBody: string, secret: string, timestampSeconds: number): Record<string, string> {
  return {
    'x-webhook-id': id,
    'x-webhook-timestamp': String(timestampSeconds),
    'x-webhook-signature': `sha256=${hmacHex(secret, `${id}.${timestampSeconds}.${rawBody}`)}`,
  };
}
