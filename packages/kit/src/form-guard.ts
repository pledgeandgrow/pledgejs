/**
 * Hardened forms: `action({ protect })` and `<Form guard>`.
 *
 * Eight layers, checked cheapest first; the first failure stops the submit:
 *
 *   1. per-form rate limits, per IP and per account, and lockouts after
 *      repeated failures;
 *   2. a server-issued form token: signed, single use, expiring, bound to the
 *      browser (a hash of its CSRF cookie), the signed-in user, the action and
 *      the fields the form may post;
 *   3. a honeypot field (hidden from people, filled by bots);
 *   4. a minimum fill time (a bot posts in milliseconds);
 *   5. proof of work (pow.ts), its difficulty raised for IPs and accounts with
 *      recent failures;
 *   6. schema-only input: any field the form was not issued for is refused;
 *   7. upload checks live in `createUploader` (uploads.ts);
 *   8. the audit trail: every refusal is recorded with its real reason, while
 *      the client always gets the same generic error, so a bot learns nothing.
 *
 * The page issues a guard with `myAction.issueGuard(...)` and renders it with
 * `<Form guard={…}>`; `handleRequest` checks it.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { CONFIRM_FIELD, CSRF_FIELD, GUARD_FIELD, POW_FIELD, SUBMISSION_FIELD } from './constants';
import { leadingZeroBits, powInput } from './pow';

export { GUARD_FIELD, POW_FIELD };

export type ProtectPreset = 'default' | 'public' | 'strict';

export interface FormProtection {
  /**
   * `default`: forms behind a login (token, honeypot, timing, schema-only, limits).
   * `public`: anonymous forms such as a contact page (adds proof of work, tighter per-IP limits).
   * `strict`: sign-in, sign-up, password reset (harder proof of work, JavaScript required, short lockouts).
   */
  preset?: ProtectPreset;
  /** HMAC key; defaults to `PLEDGE_SECRET` / `SESSION_SECRET`, else a per-process key. Share it across instances. */
  secret?: string;
  /** Token lifetime (default 2 h). */
  ttlMs?: number;
  /** Fastest plausible human fill time (preset default: 800 ms, public 2 s, strict 1.5 s). */
  minFillMs?: number;
  /** Proof-of-work base difficulty in bits; 0 turns it off (preset default: 0, public 12, strict 14). */
  powBits?: number;
  /** Upper bound for adaptive difficulty (default 22 bits, about 4 million hashes). */
  maxPowBits?: number;
  /**
   * Without JavaScript the browser cannot solve the puzzle. When allowed
   * (default for `public`), a post with no solution is accepted only from an
   * IP with no recent failures and after `noScriptMinFillMs` (default 5 s).
   */
  allowNoScript?: boolean;
  noScriptMinFillMs?: number;
  /** Submissions per window, per IP and per account (preset defaults below). */
  rateLimit?: { perIp?: number; perAccount?: number; windowMs?: number };
  /** Failures (refusals, 401/403) before a lockout; window and lockout length. */
  lockout?: { failures?: number; windowMs?: number };
  /** Used tokens and counters; the default is in memory (one instance). Use `redisGuardStore` with more than one instance. */
  store?: GuardStore;
  now?: () => number;
}

/** Storage for used tokens and windowed counters. */
export interface GuardStore {
  /** True when every instance sees the same data (Redis). The memory store is not shared. */
  readonly shared?: boolean;
  /** Records `id` as used until `expiresAt`; resolves false when it was already used. */
  consume(id: string, expiresAt: number): boolean | Promise<boolean>;
  /** Adds one to `key` for a fixed window of `windowMs`; resolves the count in the current window. */
  incr(key: string, windowMs: number): number | Promise<number>;
  /** The count in `key`'s current window (0 when none). */
  get(key: string): number | Promise<number>;
}

/** In-memory guard store, bounded and pruned of expired entries. One instance only. */
export function memoryGuardStore(opts: { max?: number; now?: () => number } = {}): GuardStore {
  const max = opts.max ?? 100_000;
  const now = opts.now ?? Date.now;
  const used = new Map<string, number>();
  const counters = new Map<string, { count: number; resetAt: number }>();
  const prune = <V>(m: Map<string, V>, expiry: (v: V) => number) => {
    if (m.size < max) return;
    const t = now();
    for (const [k, v] of m) if (expiry(v) <= t) m.delete(k);
    while (m.size >= max) m.delete(m.keys().next().value as string);
  };
  return {
    shared: false,
    consume(id, expiresAt) {
      prune(used, (exp) => exp);
      if (used.has(id)) return false;
      used.set(id, expiresAt);
      return true;
    },
    incr(key, windowMs) {
      const t = now();
      const hit = counters.get(key);
      if (hit && hit.resetAt > t) {
        hit.count++;
        return hit.count;
      }
      prune(counters, (v) => v.resetAt);
      counters.set(key, { count: 1, resetAt: t + windowMs });
      return 1;
    },
    get(key) {
      const hit = counters.get(key);
      return hit && hit.resetAt > now() ? hit.count : 0;
    },
  };
}

/**
 * A Redis client that runs Lua: `eval(script, keys, args)`. The
 * `ioredisClient()` and `nodeRedisClient()` adapters from pledgestack/server
 * return one, so the rate limiter and forms can share a connection.
 */
export interface RedisGuardClient {
  eval?(script: string, keys: string[], args: string[]): Promise<unknown>;
}

const CONSUME_LUA = `if redis.call('SET', KEYS[1], '1', 'PX', ARGV[1], 'NX') then return 1 end
return 0`;
const INCR_LUA = `local n = redis.call('INCR', KEYS[1])
if n == 1 or redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return n`;
const GET_LUA = `return tonumber(redis.call('GET', KEYS[1]) or '0')`;

/**
 * Guard store on Redis, for apps with more than one instance: used tokens and
 * counters are seen by all of them. Each operation is one atomic script.
 * When Redis fails, the error propagates and the submission is refused.
 */
export function redisGuardStore(options: { client: RedisGuardClient; prefix?: string; now?: () => number }): GuardStore {
  const prefix = options.prefix ?? 'pledge:fg:';
  const now = options.now ?? Date.now;
  const run = async (script: string, key: string, args: string[] = []): Promise<number> => {
    if (!options.client.eval) throw new Error('redisGuardStore needs a client with eval (use ioredisClient() or nodeRedisClient())');
    return Number(await options.client.eval(script, [`${prefix}${key}`], args));
  };
  return {
    shared: true,
    consume: async (id, expiresAt) => (await run(CONSUME_LUA, `used|${id}`, [String(Math.max(1000, expiresAt - now()))])) === 1,
    incr: (key, windowMs) => run(INCR_LUA, key, [String(Math.max(1, Math.round(windowMs)))]),
    get: (key) => run(GET_LUA, key),
  };
}

const warned = new Set<string>();
function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[pledgestack] ${message}`);
}

interface Resolved {
  preset: ProtectPreset;
  secret: string;
  ttlMs: number;
  minFillMs: number;
  powBits: number;
  maxPowBits: number;
  allowNoScript: boolean;
  noScriptMinFillMs: number;
  perIp: number;
  perAccount: number;
  rateWindowMs: number;
  lockoutFailures: number;
  lockoutWindowMs: number;
  store: GuardStore;
  now: () => number;
}

const PRESETS: Record<ProtectPreset, Omit<Resolved, 'preset' | 'secret' | 'store' | 'now' | 'ttlMs' | 'maxPowBits' | 'noScriptMinFillMs' | 'rateWindowMs' | 'lockoutWindowMs'>> = {
  default: { minFillMs: 800, powBits: 0, allowNoScript: true, perIp: 60, perAccount: 30, lockoutFailures: 20 },
  public: { minFillMs: 2000, powBits: 12, allowNoScript: true, perIp: 10, perAccount: 10, lockoutFailures: 10 },
  strict: { minFillMs: 1500, powBits: 14, allowNoScript: false, perIp: 10, perAccount: 5, lockoutFailures: 5 },
};

let processKey: string | null = null;
function guardSecret(opt?: string): string {
  const env = typeof process !== 'undefined' ? process.env.PLEDGE_SECRET ?? process.env.SESSION_SECRET ?? process.env.PLEDGE_SESSION_SECRET : undefined;
  if (opt ?? env) return (opt ?? env)!;
  if (process.env.NODE_ENV === 'production') {
    warnOnce('secret', 'hardened forms sign their tokens with a per-process key: tokens stop working after a restart and on other instances. Set PLEDGE_SECRET.');
  }
  return (processKey ??= randomBytes(32).toString('hex'));
}

export function resolveProtection(p: FormProtection | ProtectPreset | true): Resolved {
  const o: FormProtection = p === true ? {} : typeof p === 'string' ? { preset: p } : p;
  const preset = o.preset ?? 'default';
  const base = PRESETS[preset];
  if (!o.store && process.env.NODE_ENV === 'production' && process.env.PLEDGE_ALLOW_PROCESS_RATE_LIMIT !== '1') {
    warnOnce('store', 'hardened forms keep used tokens and counters in this process: with several instances, limits multiply and a token can be replayed on another instance. Pass protect.store (redisGuardStore) or set PLEDGE_ALLOW_PROCESS_RATE_LIMIT=1 for a single instance.');
  }
  return {
    preset,
    secret: guardSecret(o.secret),
    ttlMs: o.ttlMs ?? 2 * 60 * 60_000,
    minFillMs: o.minFillMs ?? base.minFillMs,
    powBits: Math.max(0, Math.min(o.powBits ?? base.powBits, 30)),
    maxPowBits: Math.max(0, Math.min(o.maxPowBits ?? 22, 30)),
    allowNoScript: o.allowNoScript ?? base.allowNoScript,
    noScriptMinFillMs: o.noScriptMinFillMs ?? 5000,
    perIp: o.rateLimit?.perIp ?? base.perIp,
    perAccount: o.rateLimit?.perAccount ?? base.perAccount,
    rateWindowMs: o.rateLimit?.windowMs ?? 60_000,
    lockoutFailures: o.lockout?.failures ?? base.lockoutFailures,
    lockoutWindowMs: o.lockout?.windowMs ?? 15 * 60_000,
    store: o.store ?? memoryGuardStore({ now: o.now }),
    now: o.now ?? Date.now,
  };
}

/** What `<Form guard>` renders: the signed token, the honeypot's name and the puzzle. */
export interface FormGuard {
  token: string;
  honeypot: string;
  /** Proof-of-work challenge (the token id) and its difficulty in bits; 0 = none. */
  challenge: string;
  difficulty: number;
  /** Whether the form may be posted without JavaScript (no puzzle solved). */
  noScript: boolean;
  /** The minimum fill time: `<Form>` and `<GuardFields>` hold an earlier submit until it has passed. */
  minFillMs: number;
}

interface TokenPayload {
  /** action name */ a: string;
  /** token id (also the PoW challenge) */ i: string;
  /** issued at, ms */ t: number;
  /** expires at, ms */ e: number;
  /** browser binding: hash of the CSRF token */ b: string;
  /** user id ('' when anonymous) */ u: string;
  /** PoW difficulty */ d: number;
  /** fields the form may post */ f: string[];
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const unb64 = (s: string) => Buffer.from(s, 'base64url').toString('utf8');
const bindingOf = (csrf: string) => createHash('sha256').update(`pledge-guard-bind|${csrf}`).digest('base64url').slice(0, 22);
const mac = (secret: string, body: string) => createHmac('sha256', secret).update(`pledge-form-guard|${body}`).digest('base64url');

/** The honeypot's field name: attractive to bots, never one of the form's own fields. */
export function honeypotName(fields: readonly string[]): string {
  for (const name of ['website', 'homepage', 'url_2', 'company_site']) if (!fields.includes(name)) return name;
  // Deterministic: the server recomputes it from the token's field list.
  return `hp_${createHash('sha256').update(fields.join('|')).digest('hex').slice(0, 8)}`;
}

/** Keys of current failures and rate counters for one form. */
function keys(action: string, ip: string | undefined, user: string | undefined) {
  return {
    ipRate: ip ? `rate|${action}|ip|${ip}` : null,
    userRate: user ? `rate|${action}|user|${user}` : null,
    ipFail: ip ? `fail|${action}|ip|${ip}` : null,
    userFail: user ? `fail|${action}|user|${user}` : null,
  };
}

async function failures(r: Resolved, action: string, ip?: string, user?: string): Promise<number> {
  const k = keys(action, ip, user);
  const [a, b] = await Promise.all([k.ipFail ? r.store.get(k.ipFail) : 0, k.userFail ? r.store.get(k.userFail) : 0]);
  return Math.max(a, b);
}

/** Base difficulty plus 2 bits per doubling of recent failures, capped. */
export function difficultyFor(r: Pick<Resolved, 'powBits' | 'maxPowBits'>, recentFailures: number): number {
  if (r.powBits <= 0 && recentFailures < 3) return 0;
  const base = r.powBits > 0 ? r.powBits : 10;
  const extra = recentFailures > 0 ? 2 * Math.floor(Math.log2(1 + recentFailures)) : 0;
  return Math.min(r.maxPowBits, base + extra);
}

export interface IssueGuardInput {
  /** The CSRF token rendered in the same form (binds the guard to this browser). */
  csrfToken: string;
  /** The signed-in user, when there is one. */
  userId?: string | null;
  /** The client IP (`req.ip`, resolved through trustedProxies): raises the difficulty after failures. */
  ip?: string;
  /** The fields this form renders; defaults to the action's schema fields. */
  fields?: readonly string[];
}

export async function issueGuard(r: Resolved, action: string, schemaFields: readonly string[], input: IssueGuardInput): Promise<FormGuard> {
  const now = r.now();
  const fields = [...(input.fields ?? schemaFields)].sort();
  const recent = await failures(r, action, input.ip, input.userId ?? undefined);
  const payload: TokenPayload = {
    a: action,
    i: randomBytes(12).toString('base64url'),
    t: now,
    e: now + r.ttlMs,
    b: bindingOf(input.csrfToken),
    u: input.userId ?? '',
    d: difficultyFor(r, recent),
    f: fields,
  };
  const body = b64(JSON.stringify(payload));
  return {
    token: `${body}.${mac(r.secret, body)}`,
    honeypot: honeypotName(fields),
    challenge: payload.i,
    difficulty: payload.d,
    noScript: r.allowNoScript && recent === 0,
    minFillMs: r.minFillMs,
  };
}

function readToken(r: Resolved, token: unknown): TokenPayload | null {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const want = Buffer.from(mac(r.secret, body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const p = JSON.parse(unb64(body)) as TokenPayload;
    if (typeof p.a !== 'string' || typeof p.i !== 'string' || !Array.isArray(p.f)) return null;
    return p;
  } catch {
    return null;
  }
}

/** Framework fields every guarded form may post besides its own. */
const FRAMEWORK_FIELDS = new Set([CSRF_FIELD, SUBMISSION_FIELD, GUARD_FIELD, POW_FIELD, CONFIRM_FIELD]);

/** Top-level name of a posted field: `items.0.sku` and `items[0][sku]` → `items`. */
const topName = (name: string) => name.split(/[.[]/, 1)[0];

export type GuardRefusal =
  | 'rate_limited'
  | 'locked_out'
  | 'missing_token'
  | 'bad_token'
  | 'wrong_action'
  | 'expired'
  | 'wrong_browser'
  | 'wrong_user'
  | 'replayed'
  | 'honeypot'
  | 'too_fast'
  | 'pow_missing'
  | 'pow_wrong'
  | 'pow_outdated'
  | 'unknown_field';

export interface GuardRequest {
  action: string;
  token: unknown;
  /** The CSRF token from the browser's cookie (already checked against the form's). */
  csrfCookie: string | undefined;
  userId?: string | null;
  ip?: string;
  /** Names of every posted field (form entries or JSON keys). */
  postedFields: readonly string[];
  /** The honeypot's value, read by the caller from the token's honeypot name. */
  readField: (name: string) => string | undefined;
}

export type GuardCheck = { ok: true; payload: TokenPayload } | { ok: false; status: 403 | 429; reason: GuardRefusal; retryAfterMs?: number };

/** Runs layers 1–6. A refusal is recorded as a failure (it feeds lockouts and adaptive difficulty). */
export async function checkGuard(r: Resolved, req: GuardRequest): Promise<GuardCheck> {
  const user = req.userId ?? undefined;
  const k = keys(req.action, req.ip, user);
  const refuse = async (reason: GuardRefusal, status: 403 | 429 = 403, retryAfterMs?: number): Promise<GuardCheck> => {
    if (reason !== 'rate_limited' && reason !== 'locked_out') await recordFailure(r, req.action, req.ip, user);
    return { ok: false, status, reason, retryAfterMs };
  };

  // 1. Rate limits and lockouts (no token parsing before this).
  const [ipCount, userCount] = await Promise.all([
    k.ipRate ? r.store.incr(k.ipRate, r.rateWindowMs) : 0,
    k.userRate ? r.store.incr(k.userRate, r.rateWindowMs) : 0,
  ]);
  if (ipCount > r.perIp || userCount > r.perAccount) return refuse('rate_limited', 429, r.rateWindowMs);
  const recent = await failures(r, req.action, req.ip, user);
  if (recent >= r.lockoutFailures) return refuse('locked_out', 429, r.lockoutWindowMs);

  // 2. The token: signature, action, expiry, browser, user, single use.
  if (req.token === undefined || req.token === '') return refuse('missing_token');
  const p = readToken(r, req.token);
  if (!p) return refuse('bad_token');
  if (p.a !== req.action) return refuse('wrong_action');
  const now = r.now();
  if (p.e <= now) return refuse('expired');
  if (!req.csrfCookie || bindingOf(req.csrfCookie) !== p.b) return refuse('wrong_browser');
  if (p.u !== (req.userId ?? '')) return refuse('wrong_user');

  // 3. Honeypot.
  const hp = req.readField(honeypotName(p.f));
  if (hp !== undefined && hp !== '') return refuse('honeypot');

  // 6 (before the costly parts). Only the fields this form was issued for.
  const allowed = new Set([...p.f, honeypotName(p.f)]);
  for (const name of req.postedFields) {
    if (!FRAMEWORK_FIELDS.has(name) && !allowed.has(topName(name))) return refuse('unknown_field');
  }

  // 4 and 5. Timing and proof of work.
  const elapsed = now - p.t;
  if (elapsed < r.minFillMs) return refuse('too_fast');
  const required = difficultyFor(r, recent);
  if (p.d < required) return refuse('pow_outdated');
  if (p.d > 0) {
    const nonce = req.readField(POW_FIELD);
    if (!nonce) {
      const noScriptOk = r.allowNoScript && recent === 0 && elapsed >= r.noScriptMinFillMs;
      if (!noScriptOk) return refuse('pow_missing');
    } else {
      if (!/^\d{1,12}$/.test(nonce)) return refuse('pow_wrong');
      const digest = createHash('sha256').update(powInput(p.i, nonce)).digest();
      if (leadingZeroBits(digest) < p.d) return refuse('pow_wrong');
    }
  }

  // Single use last: a refused post does not burn the token of an honest retry.
  if (!(await r.store.consume(`${p.a}|${p.i}`, p.e))) return refuse('replayed');
  return { ok: true, payload: p };
}

/** Counts a failure for the IP and the account (refusals, failed sign-ins). */
export async function recordFailure(r: Resolved, action: string, ip?: string, user?: string): Promise<void> {
  const k = keys(action, ip, user);
  await Promise.all([k.ipFail ? r.store.incr(k.ipFail, r.lockoutWindowMs) : 0, k.userFail ? r.store.incr(k.userFail, r.lockoutWindowMs) : 0]);
}

/** The one message every refusal shows: it says nothing about which check failed. */
export const GUARD_ERROR = 'This form could not be submitted. Reload the page and try again.';
export const RATE_LIMIT_ERROR = 'Too many attempts. Wait a few minutes and try again.';
