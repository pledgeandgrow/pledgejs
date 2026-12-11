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
