/**
 * Personal data markers (ROADMAP goal 60) and log-safe client addresses
 * (ROADMAP goal 58).
 *
 * `pii(value)` boxes a value as personal data. The box renders as `[PII]`
 * when stringified or serialised, so a marked value that reaches a log line,
 * an analytics payload or `JSON.stringify` never carries the data. The
 * framework logger, the kit audit log and the privacy package's third-party
 * senders recognise the box (via a `Symbol.for` brand, so separate bundles
 * agree) and redact it or refuse to send it without consent. App code reads
 * the value with `revealPii()` where it legitimately needs it (rendering the
 * user's own profile, sending them an email).
 *
 * Defined here (not in pledgestack-privacy) so the server logger and kit can
 * recognise marked values without depending on the privacy package.
 */

const PII_BRAND: unique symbol = Symbol.for('pledgestack.pii');

/** Placeholder a marked value renders as. */
export const PII_REDACTED = '[PII]';

/** A personal-data value of type `T`. Read it with `revealPii()`. */
export interface Pii<T = unknown> {
  readonly [PII_BRAND]: { readonly value: T; readonly category?: string };
}

/** Marks `value` as personal data (`category` e.g. 'email', 'name', 'address'). */
export function pii<T>(value: T, category?: string): Pii<T> {
  if (isPii(value)) return value as unknown as Pii<T>;
  return Object.freeze({
    [PII_BRAND]: Object.freeze({ value, category }),
    toString: () => PII_REDACTED,
    toJSON: () => PII_REDACTED,
    [Symbol.for('nodejs.util.inspect.custom')]: () => PII_REDACTED,
  }) as unknown as Pii<T>;
}

/** True when `value` is a `pii()` box. */
export function isPii(value: unknown): value is Pii<unknown> {
  return typeof value === 'object' && value !== null && PII_BRAND in value;
}

/** The category given to `pii()`, if any. */
export function piiCategory(value: Pii<unknown>): string | undefined {
  return value[PII_BRAND].category;
}

/** Reads a marked value (or returns an unmarked one unchanged). */
export function revealPii<T>(value: Pii<T> | T): T {
  return isPii(value) ? (value as Pii<T>)[PII_BRAND].value : (value as T);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Whether `value` is, or (through arrays/plain objects) contains, a `pii()` box. */
export function containsPii(value: unknown, seen: Set<object> = new Set()): boolean {
  if (isPii(value)) return true;
  if (typeof value !== 'object' || value === null || seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some((v) => containsPii(v, seen));
  if (isPlainObject(value)) return Object.values(value).some((v) => containsPii(v, seen));
  return false;
}

/** Deep copy with every `pii()` box replaced by `replacement` (default `[PII]`). */
export function redactPii<T>(value: T, replacement: unknown = PII_REDACTED, seen: Set<object> = new Set()): T {
  if (isPii(value)) return replacement as T;
  if (typeof value !== 'object' || value === null) return value;
  if (seen.has(value)) return '[Circular]' as unknown as T;
  seen.add(value);
  let out: unknown = value;
  if (Array.isArray(value)) out = value.map((v) => redactPii(v, replacement, seen));
  else if (isPlainObject(value)) {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) o[k] = redactPii(v, replacement, seen);
    out = o;
  }
  seen.delete(value);
  return out as T;
}

/** Deep copy with every `pii()` box replaced by its value (for consented sends). */
export function revealAllPii<T>(value: T, seen: Set<object> = new Set()): T {
  if (isPii(value)) return revealPii(value) as T;
  if (typeof value !== 'object' || value === null || seen.has(value)) return value;
  seen.add(value);
  let out: unknown = value;
  if (Array.isArray(value)) out = value.map((v) => revealAllPii(v, seen));
  else if (isPlainObject(value)) {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) o[k] = revealAllPii(v, seen);
    out = o;
  }
  seen.delete(value);
  return out as T;
}

/** Marks the named fields of a record as PII (e.g. a schema's `piiFields`). */
export function markPiiFields<T extends Record<string, unknown>>(record: T, fields: readonly string[]): T {
  const out: Record<string, unknown> = { ...record };
  for (const f of fields) {
    if (Object.hasOwn(out, f) && out[f] !== undefined && out[f] !== null) out[f] = pii(out[f], f);
  }
  return out as T;
}

// ── ROADMAP goal 58: client addresses in logs ───────────────────────────────

/** How client IP addresses appear in framework logs and audit events. */
export type IpLogMode = 'truncate' | 'omit' | 'full';

/**
 * Truncates an IP address: IPv4 to its /24 (`203.0.113.0`), IPv6 to its /48
 * (`2001:db8:85a3::`). IPv4-mapped IPv6 is treated as IPv4. Anything that is
 * not an IP address (e.g. `unknown`) is returned as `'[redacted]'`.
 */
export function truncateIp(ip: string): string {
  let s = ip.trim();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(s);
  if (mapped) s = mapped[1];
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0`;
  const bare = s.replace(/^\[|\](?::\d+)?$/g, '').split('%')[0];
  if (bare.includes(':') && /^[0-9a-f:.]+$/i.test(bare)) {
    const [head, tail] = bare.split('::');
    const headParts = head ? head.split(':') : [];
    const tailParts = tail !== undefined && tail !== '' ? tail.split(':') : [];
    const missing = 8 - headParts.length - tailParts.length;
    const groups = tail !== undefined ? [...headParts, ...Array(Math.max(missing, 0)).fill('0'), ...tailParts] : headParts;
    if (groups.length < 3) return '[redacted]';
    const first3 = groups.slice(0, 3).map((g) => (parseInt(g || '0', 16) || 0).toString(16));
    return `${first3.join(':')}::`;
  }
  return '[redacted]';
}

/**
 * The form of `ip` a log line or audit event may carry: truncated by
 * default, omitted with `logging.ip: 'omit'`, full only with
 * `unsafe.fullIpLogging: true`.
 */
export function ipForLog(
  ip: string | undefined,
  config: { logging?: { ip?: 'truncate' | 'omit' }; unsafe?: { fullIpLogging?: true } } = {},
): string | undefined {
  if (ip === undefined || ip === '') return ip;
  if (config.unsafe?.fullIpLogging === true) return ip;
  if (config.logging?.ip === 'omit') return undefined;
  return truncateIp(ip);
}

// ── ROADMAP-2 goal 163: scrub free text in logs, error reports and traces ───

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g;
const BEARER_RE = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
/** Well-known secret formats: Stripe, GitHub, Slack, AWS access keys, PledgeStack API keys, private keys. */
const KEY_RE = /\b(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|psk_[A-Za-z0-9_-]{16,})\b/g;
const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
/** `token=…`, `password: …`, `"apiKey":"…"` and friends — the value is replaced, the name kept. */
const SECRET_PARAM_RE = /((?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|api[_-]?key|apikey|secret|client[_-]?secret|password|passwd|pwd|session(?:[_-]?id)?|signature)["']?\s*[:=]\s*["']?)(?!\[)([^\s"'&;,)}\]]{4,})/gi;
const IPV4_RE = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g;
/** IPv6 candidates: hex groups and colons, validated by `isIpv6` before rewriting. */
const IPV6_RE = /(?<![0-9A-Za-z:.])(?=[0-9A-Fa-f:]*:[0-9A-Fa-f]*:)[0-9A-Fa-f:]{2,39}(?![0-9A-Za-z:.])/g;
const MAPPED_V4_RE = /::ffff:((?:\d{1,3}\.){3}\d{1,3})/gi;
const URL_EMAIL_RE = /[A-Za-z0-9._+-]+%40[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/gi;

function isIpv6(s: string): boolean {
  if (!/[0-9A-Fa-f]/.test(s)) return false;
  const compressed = s.split('::');
  if (compressed.length > 2) return false;
  const groups = s.split(':').filter((g) => g !== '');
  if (groups.some((g) => g.length > 4)) return false;
  return compressed.length === 2 ? groups.length <= 7 : groups.length === 8;
}

export interface ScrubOptions {
  /** IP addresses: truncated (default), removed, or kept (`unsafe.fullIpLogging`). */
  ip?: IpLogMode;
}

/**
 * Scrubs personal data and secrets out of free text — log messages, error
 * messages and stacks, span attributes: email addresses become `[email]`,
 * tokens, keys, passwords and JWTs become `[token]`, and IP addresses are
 * truncated (IPv4 /24, IPv6 /48) unless `ip: 'full'`.
 */
export function scrubSensitiveText(text: string, options: ScrubOptions = {}): string {
  if (typeof text !== 'string' || text.length === 0) return text;
  let out = text
    .replace(PRIVATE_KEY_RE, '[token]')
    .replace(JWT_RE, '[token]')
    .replace(BEARER_RE, (_m, scheme: string) => `${scheme} [token]`)
    .replace(KEY_RE, '[token]')
    .replace(SECRET_PARAM_RE, (_m, name: string) => `${name}[token]`)
    .replace(EMAIL_RE, '[email]')
    .replace(URL_EMAIL_RE, '[email]');
  const mode = options.ip ?? 'truncate';
  if (mode !== 'full') {
    const v4 = (ip: string) => (mode === 'omit' ? '[ip]' : truncateIp(ip));
    out = out.replace(MAPPED_V4_RE, (_m, ip: string) => (mode === 'omit' ? '[ip]' : `::ffff:${truncateIp(ip)}`));
    out = out.replace(IPV4_RE, v4);
    out = out.replace(IPV6_RE, (ip) => {
      // Only rewrite real IPv6 addresses (not `12:30:45` clock times).
      if (!isIpv6(ip)) return ip;
      return mode === 'omit' ? '[ip]' : truncateIp(ip);
    });
  }
  return out;
}

/** A copy of `error` whose message, stack and cause chain are scrubbed (for logs and error reports). */
export function scrubError<E extends Error>(error: E, options: ScrubOptions = {}, depth = 0): Error {
  const out = new Error(scrubSensitiveText(String(error.message ?? ''), options));
  out.name = error.name;
  out.stack = error.stack ? scrubSensitiveText(error.stack, options) : out.stack;
  const cause = (error as { cause?: unknown }).cause;
  if (cause !== undefined && depth < 5) {
    (out as { cause?: unknown }).cause = cause instanceof Error ? scrubError(cause, options, depth + 1) : typeof cause === 'string' ? scrubSensitiveText(cause, options) : '[cause]';
  }
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' || typeof code === 'number') (out as { code?: unknown }).code = code;
  return out;
}
