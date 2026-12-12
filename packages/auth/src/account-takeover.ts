/**
 * Account-takeover protections (ROADMAP-2 goal 154):
 *
 * - `CredentialStuffingDetector`: one source failing logins against many
 *   different accounts is stuffing, not a forgotten password. Complements
 *   the per-account `AccountLockoutManager`, which stuffing evades by
 *   trying each account once.
 * - `checkBreachedPassword`: Have I Been Pwned range API with k-anonymity:
 *   only the first 5 hex chars of the SHA-1 leave the server, with response
 *   padding on, so the service learns neither the password nor its hash.
 * - `NewDeviceNotifier`: tells the user when their account signs in from a
 *   device it has not seen. Stores only HMACs of device ids.
 */

import { createHash, createHmac } from 'node:crypto';
import type { SecurityKeyValueStore } from './security-store';

const STUFFING_PREFIX = 'pledge:ato:src:';
const DEVICE_PREFIX = 'pledge:ato:dev:';

export interface CredentialStuffingOptions {
  store: SecurityKeyValueStore;
  /** Sliding window for counting failures. Default 15 minutes. */
  windowMs?: number;
  /** Distinct accounts one source may fail against in the window. Default 5. */
  maxAccountsPerSource?: number;
  /** Failures one source may have in the window, any account. Default 30. */
  maxFailuresPerSource?: number;
  /** How long a flagged source stays blocked. Default 1 hour. */
  blockMs?: number;
}

export interface StuffingVerdict {
  blocked: boolean;
  reason?: 'many-accounts' | 'many-failures';
  /** Milliseconds until the block lifts. */
  retryAfterMs?: number;
}

interface SourceState {
  /** Short hashes of the accounts failed against, oldest first, with their time. */
  fails: [string, number][];
  blockedUntil?: number;
}

/** Hashes keep account names out of the store. */
function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('base64url').slice(0, 16);
}

export class CredentialStuffingDetector {
  private readonly store: SecurityKeyValueStore;
  private readonly windowMs: number;
  private readonly maxAccounts: number;
  private readonly maxFailures: number;
  private readonly blockMs: number;

  constructor(opts: CredentialStuffingOptions) {
    this.store = opts.store;
    this.windowMs = opts.windowMs ?? 15 * 60_000;
    this.maxAccounts = opts.maxAccountsPerSource ?? 5;
    this.maxFailures = opts.maxFailuresPerSource ?? 30;
    this.blockMs = opts.blockMs ?? 60 * 60_000;
  }

  private key(source: string): string {
    return STUFFING_PREFIX + shortHash(source);
  }

  private async read(source: string, now: number): Promise<SourceState> {
    const raw = await this.store.get(this.key(source));
    let state: SourceState = { fails: [] };
    if (raw) {
      try {
        state = JSON.parse(raw) as SourceState;
      } catch {
        state = { fails: [] };
      }
    }
    state.fails = (Array.isArray(state.fails) ? state.fails : []).filter((f) => Array.isArray(f) && now - f[1] < this.windowMs);
    return state;
  }

  /** Call before checking the password. A blocked source must get the same response as a wrong password. */
  async check(source: string, now = Date.now()): Promise<StuffingVerdict> {
    const state = await this.read(source, now);
    if (state.blockedUntil && state.blockedUntil > now) return { blocked: true, reason: this.reasonFor(state), retryAfterMs: state.blockedUntil - now };
    return { blocked: false };
  }

  /** Record a failed login from `source` (IP or IP prefix) for `account`. */
  async recordFailure(source: string, account: string, now = Date.now()): Promise<StuffingVerdict> {
    const state = await this.read(source, now);
    state.fails.push([shortHash(account.toLowerCase()), now]);
    // Bound the record: the window only needs maxFailures + 1 entries.
    if (state.fails.length > this.maxFailures + 1) state.fails = state.fails.slice(-(this.maxFailures + 1));
    const reason = this.reasonFor(state);
    if (reason && !(state.blockedUntil && state.blockedUntil > now)) state.blockedUntil = now + this.blockMs;
    await this.store.set(this.key(source), JSON.stringify(state), Math.max(this.windowMs, this.blockMs));
    return reason ? { blocked: true, reason, retryAfterMs: state.blockedUntil! - now } : { blocked: false };
  }

  private reasonFor(state: SourceState): StuffingVerdict['reason'] {
    if (new Set(state.fails.map((f) => f[0])).size > this.maxAccounts) return 'many-accounts';
    if (state.fails.length > this.maxFailures) return 'many-failures';
    return undefined;
  }
}

export interface BreachedPasswordOptions {
  /** Injected for tests and proxies; defaults to global fetch. */
  fetch?: typeof fetch;
  /** Range API base. Default https://api.pwnedpasswords.com/range/ */
  endpoint?: string;
  /** Request timeout. Default 3000 ms. */
  timeoutMs?: number;
}

export interface BreachedPasswordResult {
  /** false when the service could not be reached: the caller decides (fail open by default). */
  checked: boolean;
  breached: boolean;
  /** Times the password appears in known breaches. */
  count: number;
}

/**
 * Checks a password against known breaches with k-anonymity: only the first
 * five hex characters of its SHA-1 are sent, and `Add-Padding` makes every
 * response look alike. Never throws; an unreachable service gives
 * `{ checked: false }`.
 */
export async function checkBreachedPassword(password: string, opts: BreachedPasswordOptions = {}): Promise<BreachedPasswordResult> {
  const sha1 = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  const doFetch = opts.fetch ?? globalThis.fetch;
  const endpoint = opts.endpoint ?? 'https://api.pwnedpasswords.com/range/';
  try {
    const res = await doFetch(endpoint + prefix, {
      headers: { 'Add-Padding': 'true' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 3000),
    });
    if (!res.ok) return { checked: false, breached: false, count: 0 };
    const body = await res.text();
    for (const line of body.split('\n')) {
      const [s, n] = line.trim().split(':');
      if (s === suffix) {
        const count = Number.parseInt(n ?? '0', 10) || 0;
        // Padding rows carry count 0.
        return { checked: true, breached: count > 0, count };
      }
    }
    return { checked: true, breached: false, count: 0 };
  } catch {
    return { checked: false, breached: false, count: 0 };
  }
}

export interface LoginDevice {
  userId: string;
  /** Long-lived random id from a device cookie (preferred), or a user-agent fallback. */
  deviceId: string;
  userAgent?: string;
  ip?: string;
}

export interface NewDeviceNotice {
  userId: string;
  userAgent?: string;
  /** IP truncated to /24 (IPv4) or /48 (IPv6) so the notice does not carry the full address. */
  ipPrefix?: string;
  at: Date;
}

export interface NewDeviceNotifierOptions {
  store: SecurityKeyValueStore;
  /** HMAC key for device ids (any server secret). */
  secret: string;
  /** Called once per unseen device; send an email or push here. */
  notify: (notice: NewDeviceNotice) => void | Promise<void>;
  /** How long a device stays known. Default 180 days. */
  rememberMs?: number;
}

export function truncateIp(ip: string | undefined): string | undefined {
  if (!ip) return undefined;
  if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + '::/48';
  const parts = ip.split('.');
  return parts.length === 4 ? `${parts.slice(0, 3).join('.')}.0/24` : undefined;
}

export class NewDeviceNotifier {
  private readonly rememberMs: number;
  constructor(private readonly opts: NewDeviceNotifierOptions) {
    this.rememberMs = opts.rememberMs ?? 180 * 24 * 60 * 60_000;
  }

  private key(userId: string, deviceId: string): string {
    return DEVICE_PREFIX + createHmac('sha256', this.opts.secret).update(`${userId}\0${deviceId}`).digest('base64url');
  }

  /** Call after a successful login. Returns whether the device was new. */
  async onLogin(login: LoginDevice, now = new Date()): Promise<{ newDevice: boolean }> {
    const key = this.key(login.userId, login.deviceId);
    const known = await this.opts.store.get(key);
    await this.opts.store.set(key, '1', this.rememberMs);
    if (known) return { newDevice: false };
    await this.opts.notify({ userId: login.userId, userAgent: login.userAgent, ipPrefix: truncateIp(login.ip), at: now });
    return { newDevice: true };
  }
}

export interface NewPasswordOptions {
  /**
   * Breached-password check, on by default. `false` opts out (for example
   * when the server must not make outbound requests); see docs/security.md
   * for what the check sends.
   */
  breachedCheck?: boolean | BreachedPasswordOptions;
}

export interface NewPasswordResult {
  valid: boolean;
  issues: string[];
  breach: BreachedPasswordResult | null;
}

/**
 * Validates a password a user is setting (sign-up, reset, change):
 * `validatePasswordStrength` plus the k-anonymity breach check.
 */
export async function validateNewPassword(
  password: string,
  validateStrength: (p: string) => { issues: string[] },
  opts: NewPasswordOptions = {},
): Promise<NewPasswordResult> {
  const issues = [...validateStrength(password).issues];
  let breach: BreachedPasswordResult | null = null;
  if (opts.breachedCheck !== false) {
    breach = await checkBreachedPassword(password, typeof opts.breachedCheck === 'object' ? opts.breachedCheck : {});
    if (breach.breached) issues.push('This password has appeared in a data breach; choose another');
  }
  return { valid: issues.length === 0, issues, breach };
}
