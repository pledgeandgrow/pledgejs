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
 * Dates, URLs and RegExps are kept (copied); a Map becomes an array of
 * `[key, value]` entries and a Set an array, both redacted; binary data
 * (Buffers, typed arrays, ArrayBuffers) becomes `'[Binary n bytes]'`.
 */
export function redactSecrets(value: unknown, seen = new WeakSet<object>()): unknown {
  if (isSecret(value)) return '[REDACTED]';
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof URL) return new URL(value.href);
  if (value instanceof RegExp) return new RegExp(value.source, value.flags);
  if (ArrayBuffer.isView(value)) return `[Binary ${value.byteLength} bytes]`;
  if (value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)) {
    return `[Binary ${value.byteLength} bytes]`;
  }
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, seen));
  if (value instanceof Map) return Array.from(value, ([k, v]) => [redactSecrets(k, seen), redactSecrets(v, seen)]);
  if (value instanceof Set) return Array.from(value, (v) => redactSecrets(v, seen));
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = redactSecrets(v, seen);
  return out;
}

// ── Rotation without restart (ROADMAP-2 goal 148) ─────────────────────────

/** Where a rotating secret is read from on every reload. */
export type SecretSource = () => string | Promise<string>;

/** Reads `name` from the environment on each reload. */
export function envSecretSource(name: string, env: Record<string, string | undefined> = process.env): SecretSource {
  return () => {
    const v = env[name];
    if (!v) throw new Error(`Missing required secret environment variable ${name}`);
    return v;
  };
}

/**
 * Reads a file on each reload (Kubernetes/Docker mounted secrets, a KMS
 * agent's output file). Trailing newlines are trimmed.
 */
export function fileSecretSource(path: string): SecretSource {
  return async () => {
    const { readFile } = await import('node:fs/promises');
    const v = (await readFile(path, 'utf-8')).replace(/[\r\n]+$/, '');
    if (!v) throw new Error(`Secret file ${path} is empty`);
    return v;
  };
}

export interface RotatingSecretOptions {
  label?: string;
  /** Re-read the source this often (ms). 0 = only on `reload()`. Default 60 s. */
  refreshMs?: number;
  /** How long a replaced value keeps verifying (ms). Default 24 h — set it to at least the session TTL. */
  overlapMs?: number;
  now?: () => number;
  /** Called after the value changed. */
  onRotate?: (info: { label: string; previous: number }) => void;
  /**
   * Called when a timed refresh fails (the last good value is kept).
   * Default: a `console.warn`, at most once every 5 minutes.
   */
  onError?: (error: unknown, info: { label: string }) => void;
}

/** Minimum gap between default refresh-failure warnings. */
const REFRESH_WARN_INTERVAL_MS = 5 * 60_000;

/**
 * A secret whose value can change while the process runs. `current()` signs
 * new data; `accepted()` (current + values replaced less than `overlapMs`
 * ago) verifies old data, so sessions signed before a rotation keep working
 * through the overlap and stop afterwards.
 */
export class RotatingSecret {
  private cur!: Secret<string>;
  private prev: Array<{ value: Secret<string>; until: number }> = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly label: string;
  private readonly now: () => number;
  private lastWarnAt = -Infinity;

  private constructor(private readonly source: SecretSource, private readonly opts: RotatingSecretOptions) {
    this.label = opts.label ?? '<rotating>';
    this.now = opts.now ?? Date.now;
  }

  /** Loads the first value (throws when the source is unavailable — fail at boot). */
  static async create(source: SecretSource, opts: RotatingSecretOptions = {}): Promise<RotatingSecret> {
    const r = new RotatingSecret(source, opts);
    r.cur = new Secret(await source(), r.label);
    const every = opts.refreshMs ?? 60_000;
    if (every > 0) {
      // A failing source keeps the last good value, but is never silent:
      // a secret that silently stops rotating is an outage waiting to happen.
      r.timer = setInterval(() => void r.reload().catch((err: unknown) => r.reportRefreshError(err)), every);
      r.timer.unref?.();
    }
    return r;
  }

  private reportRefreshError(err: unknown): void {
    try {
      if (this.opts.onError) {
        this.opts.onError(err, { label: this.label });
        return;
      }
      const t = this.now();
      if (t - this.lastWarnAt < REFRESH_WARN_INTERVAL_MS) return;
      this.lastWarnAt = t;
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[pledgestack] RotatingSecret ${this.label}: refresh failed, keeping the last good value (${message})`);
    } catch {
      // Reporting must never crash the refresh timer.
    }
  }

  current(): Secret<string> {
    return this.cur;
  }

  /** Current value first, then still-overlapping previous values. */
  accepted(): Secret<string>[] {
    const t = this.now();
    this.prev = this.prev.filter((p) => p.until > t);
    return [this.cur, ...this.prev.map((p) => p.value)];
  }

  /** Re-reads the source; returns true when the value changed. A failing source keeps the old value. */
  async reload(): Promise<boolean> {
    const next = await this.source();
    if (this.cur.equals(next)) return false;
    this.prev.unshift({ value: this.cur, until: this.now() + (this.opts.overlapMs ?? 24 * 60 * 60_000) });
    this.cur = new Secret(next, this.label);
    this.opts.onRotate?.({ label: this.label, previous: this.accepted().length - 1 });
    return true;
  }

  /**
   * Adapter for consumers that take a key ring (pledgestack-auth
   * `SessionManager({ keyring })`). The reveal happens here, once per use.
   */
  keyring(): { current(): string; previous(): string[] } {
    return {
      current: () => this.cur.reveal(),
      previous: () => this.accepted().slice(1).map((s) => s.reveal()),
    };
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export function rotatingSecret(source: SecretSource, opts?: RotatingSecretOptions): Promise<RotatingSecret> {
  return RotatingSecret.create(source, opts);
}
