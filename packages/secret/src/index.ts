/**
 * `Secret<T>` — ROADMAP goal 41, VISION "@secret (SR-13)".
 *
 * A secret reaches no output, log or return value by accident:
 *
 * - `String(s)`, `` `${s}` ``, `s + ''`, `JSON.stringify(s)` and
 *   `s.valueOf()` throw `SecretLeakError`;
 * - `console.log(s)` / `util.inspect(s)` print `Secret(<redacted>)`;
 * - the value is held in a module-private WeakMap, so it is not an own
 *   property: spreading, `Object.keys`, structured logging and the error
 *   overlay see nothing;
 * - the only way out is the explicit `reveal()` (grep-able, audited by
 *   `pledge audit`).
 *
 * Importing this package marks the importing module as secret-bearing:
 * `@pledgestack/secret` is a secret marker in the build policy (CONTRACT §3),
 * so PledgePack fails the build with PP-SEC-001 when it is reachable from a
 * client entry (ROADMAP goal 42). As a second line of defence, the module
 * refuses to load in a browser.
 */

if (typeof (globalThis as { window?: unknown }).window !== 'undefined' && typeof (globalThis as { document?: unknown }).document !== 'undefined' && !(globalThis as { __PLEDGE_ALLOW_SECRET_IN_DOM_TESTS__?: boolean }).__PLEDGE_ALLOW_SECRET_IN_DOM_TESTS__) {
  throw new Error('@pledgestack/secret was loaded in a browser: secrets are server-only (PP-SEC-001)');
}

const store = new WeakMap<Secret<unknown>, unknown>();
const labels = new WeakMap<Secret<unknown>, string>();

/** Thrown when code tries to turn a secret into a string or JSON. */
export class SecretLeakError extends Error {
  constructor(label: string, how: string) {
    super(`Secret ${label} cannot be ${how}; call .reveal() explicitly where the raw value is needed`);
    this.name = 'SecretLeakError';
  }
}

const INSPECT = Symbol.for('nodejs.util.inspect.custom');

export class Secret<T = string> {
  constructor(value: T, label = '<redacted>') {
    store.set(this, value);
    labels.set(this, label);
    Object.freeze(this);
  }

  /** The raw value. Every call site is an audited escape hatch. */
  reveal(): T {
    if (!store.has(this)) throw new TypeError('not a Secret');
    return store.get(this) as T;
  }

  /** Applies `fn` to the raw value and keeps the result secret. */
  map<U>(fn: (value: T) => U): Secret<U> {
    return new Secret(fn(this.reveal()), labels.get(this));
  }

  /** Constant-time comparison with another secret or a plain value of the same type. */
  equals(other: Secret<T> | T): boolean {
    const a = String(this.reveal());
    const b = String(other instanceof Secret ? other.reveal() : other);
    let diff = a.length ^ b.length;
    for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
    return diff === 0;
  }

  toString(): never {
    throw new SecretLeakError(labels.get(this) ?? '<redacted>', 'converted to a string');
  }

  toJSON(): never {
    throw new SecretLeakError(labels.get(this) ?? '<redacted>', 'serialized to JSON');
  }

  valueOf(): never {
    throw new SecretLeakError(labels.get(this) ?? '<redacted>', 'converted to a primitive');
  }

  [Symbol.toPrimitive](): never {
    throw new SecretLeakError(labels.get(this) ?? '<redacted>', 'converted to a primitive');
  }

  [INSPECT](): string {
    return `Secret(${labels.get(this) ?? '<redacted>'})`;
  }

  get [Symbol.toStringTag](): string {
    return 'Secret';
  }
}

/** Wraps a value. */
export function secret<T>(value: T, label?: string): Secret<T> {
  return new Secret(value, label);
}

export function isSecret(value: unknown): value is Secret<unknown> {
  return value instanceof Secret && store.has(value);
}

/**
 * Reads an environment variable as a secret. Throws when it is missing or
 * empty, so a misconfigured deployment fails at boot, not at first use.
 * The label is the variable name, never the value.
 */
export function secretFromEnv(name: string, env: Record<string, string | undefined> = process.env): Secret<string> {
  const value = env[name];
  if (value === undefined || value === '') throw new Error(`Missing required secret environment variable ${name}`);
  return new Secret(value, name);
}

/**
 * Deep copy of `value` with every `Secret` replaced by `'[REDACTED]'` — for
 * loggers, error reporters and the dev overlay. Cycles become '[Circular]'.
 */
export function redactSecrets(value: unknown, seen = new WeakSet<object>()): unknown {
  if (isSecret(value)) return '[REDACTED]';
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, seen));
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = redactSecrets(v, seen);
  return out;
}
