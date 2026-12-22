import { recordAccessCheck } from 'pledgestack-shared';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';
import type { PledgeRequest } from 'pledgestack-shared';
import { InMemorySecurityStore, type SecurityKeyValueStore } from './security-store';
import { purposeBound } from './token-purpose';
import { isSafeRedirect } from './oauth-redirect';

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem?: number },
) => Promise<Buffer>;

/**
 * Session manager — cookie-based session storage with HMAC-signed tokens.
 *
 * Sessions are stored as signed JWT-like tokens in cookies.
 * No external session store required — stateless by default.
 */

export interface SessionData {
  [key: string]: unknown;
  userId?: string;
  role?: string;
  expiresAt?: number;
  /** Session id — set automatically when a `store` is configured (revocation). */
  jti?: string;
  /** Issued-at (epoch ms) — compared with the user's permission epoch (goal 142). */
  iat?: number;
}

export interface AuthConfig {
  /**
   * Secret key for signing session tokens. When `previousSecrets` is set this
   * is the only key used to mint new tokens — the previous ones are accepted
   * for verification only, which is how you rotate the signing key without
   * logging every user out. Optional only when `keyring` is set.
   */
  secret?: string;
  /**
   * ROADMAP-2 goal 148: a live key ring (e.g. `RotatingSecret#keyring()`
   * from `pledgestack/secret`). When set it overrides `secret` and
   * `previousSecrets` on every sign/verify, so a rotated key takes effect
   * without a restart while old sessions verify through the overlap.
   */
  keyring?: { current(): string; previous(): readonly string[] };
  /**
   * Retired signing secrets still accepted for verification. Order doesn't
   * matter; drop an entry once every token signed with it has expired
   * (i.e. after `ttl`).
   */
  previousSecrets?: string[];
  /**
   * Encrypt the session payload with AES-256-GCM (key derived from `secret`
   * via scrypt). Default: false — tokens are integrity-protected but the
   * payload is readable by anyone holding the cookie. Set true when session
   * data itself is sensitive (PII, internal roles) or policy requires
   * confidentiality at rest in the cookie.
   */
  encrypt?: boolean;
  /**
   * Server-side session record store. When set, issued sessions carry a `jti`
   * recorded in the store and `verifySessionAsync`/`getSessionAsync` require
   * the record to be present — `revokeSession`/`revokeAllForUser` then
   * genuinely invalidate tokens, which stateless HMAC cookies cannot do.
   * Use a shared store (Redis/KV) for multi-instance deployments; without a
   * store the session stays stateless and revocation is a no-op.
   */
  store?: SecurityKeyValueStore;
  /** Cookie name (default: '__pledge_session') */
  cookieName?: string;
  /** Session TTL in seconds (default: 7 days) */
  ttl?: number;
  /** Cookie options */
  cookie?: {
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: 'strict' | 'lax' | 'none';
    path?: string;
    domain?: string;
  };
}

const DEFAULT_COOKIE_NAME = '__pledge_session';
const DEFAULT_TTL = 7 * 24 * 60 * 60;

const ENCRYPTED_PREFIX = 'e1';
const ENC_KEY_SALT = 'pledge-session-enc-v1';
// Pinned scrypt parameters (N/r/p) for session-payload key derivation —
// explicit so a future Node default change can't silently weaken or inflate
// the KDF. N=2^14, r=8, p=1 ≈ 16 MiB / ~50ms per derivation on commodity hw.
const SCRYPT_PARAMS = { N: 1 << 14, r: 8, p: 1 } as const;
/**
 * Minimum session secret length, signed or encrypted. A signed cookie carries
 * its payload in clear next to the MAC, so anyone holding one cookie can
 * brute-force a short secret offline and then forge sessions for any user;
 * with `encrypt: true` the AES key is derived from the secret too. Boot
 * refuses rather than warn. (`pledge auth rotate-secret` makes 64.)
 */
export const MIN_SESSION_SECRET_LENGTH = 32;
const SESSION_STORE_PREFIX = 'pledge:session:';
const USER_SESSIONS_PREFIX = 'pledge:user-sessions:';
/** Most concurrent server-side sessions kept per user; older ones are revoked. */
const MAX_SESSIONS_PER_USER = 100;
const USER_EPOCH_PREFIX = 'pledge:user-epoch:';
/** ROADMAP-2 goal 190: sessions issued at or before this time (ms) are dead (`pledge sessions revoke --all`). */
export const GLOBAL_SESSION_EPOCH_KEY = 'pledge:sessions:epoch';

/**
 * Incident response (ROADMAP-2 goal 190): revoke every session in a shared
 * store at once. Each instance's `verifySessionAsync` rejects sessions
 * issued at or before the stored epoch. The epoch expires with the longest
 * session lifetime (`ttlSeconds`), after which every older session has
 * expired anyway. Returns the epoch.
 */
export async function revokeAllSessions(store: SecurityKeyValueStore, ttlSeconds = 7 * 24 * 60 * 60, now = Date.now()): Promise<number> {
  await store.set(GLOBAL_SESSION_EPOCH_KEY, String(now), Math.max(1, ttlSeconds) * 1000);
  return now;
}

export class SessionManager {
  private staticSecret: string;
  private staticPrevious: string[];
  private keyring: AuthConfig['keyring'] | null;
  private encKeysFor = '';
  private encrypt: boolean;
  private store: SecurityKeyValueStore | null;
  private cookieName: string;
  private ttl: number;
  private cookieOpts: NonNullable<AuthConfig['cookie']>;
  private encKeys: Buffer[] | null = null;

  constructor(config: AuthConfig) {
    if (!config.secret && !config.keyring) throw new Error('SessionManager: a secret or a keyring is required');
    this.staticSecret = config.secret ?? '';
    this.staticPrevious = config.previousSecrets ?? [];
    this.keyring = config.keyring ?? null;
    this.encrypt = config.encrypt ?? false;
    this.store = config.store ?? null;
    this.cookieName = config.cookieName ?? DEFAULT_COOKIE_NAME;
    this.ttl = config.ttl ?? DEFAULT_TTL;
    this.cookieOpts = {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      ...config.cookie,
    };
    // `__Host-` pinning: when the emitted cookie can satisfy the browser's
    // __Host- rules (Secure + Path=/ + no Domain), the name is prefixed —
    // the strongest available cookie pinning, since a __Host- cookie can't
    // be set by a subdomain or over plain HTTP. Apps that opt out of Secure
    // (plain-HTTP dev) or set a Domain keep the plain name.
    const baseName = this.cookieName;
    if (
      this.cookieOpts.secure === true &&
      (this.cookieOpts.path ?? '/') === '/' &&
      !this.cookieOpts.domain &&
      !baseName.startsWith('__Host-')
    ) {
      this.cookieName = `__Host-${baseName.replace(/^__/, '')}`;
    }
    for (const s of [this.secret, ...this.previousSecrets]) {
      if (s.length < MIN_SESSION_SECRET_LENGTH) {
        throw new Error(
          `SessionManager: session secrets must be at least ${MIN_SESSION_SECRET_LENGTH} characters ` +
            '(a signed cookie lets anyone brute-force a short secret offline and forge sessions). ' +
            'Generate one with `pledge auth rotate-secret` or `openssl rand -base64 48`.',
        );
      }
    }
  }

  private get secret(): string {
    return this.keyring ? this.keyring.current() : this.staticSecret;
  }

  private get previousSecrets(): readonly string[] {
    return this.keyring ? this.keyring.previous() : this.staticPrevious;
  }

  /**
   * Zeroize derived key material. `encryptionKeys` are cached scrypt outputs;
   * call on shutdown / secret rotation so they don't linger in the heap.
   * The manager is unusable for `encrypt:true` sessions afterwards.
   */
  destroy(): void {
    if (this.encKeys) {
      for (const k of this.encKeys) k.fill(0);
      this.encKeys = null;
    }
  }

  /** Create a session token from session data.
   *
   * When a `store` is configured the token gets a `jti` but its record is
   * NOT written here — use `issueSession` (async) so the store write
   * completes before the cookie is sent. A token created with this method
   * will fail `verifySessionAsync` until issued.
   */
  createSession(data: SessionData): string {
    const iat = Date.now();
    const expiresAt = iat + this.ttl * 1000;
    const payload: SessionData = { ...data, iat, expiresAt };
    if (this.store && !payload.jti) payload.jti = generateToken(16);
    return this.encodeToken(payload);
  }

  /** Create a session token and record it server-side (when `store` is set). */
  async issueSession(data: SessionData): Promise<string> {
    const token = this.createSession(data);
    if (this.store) {
      const session = this.verifySession(token);
      if (session?.jti) {
        await this.store.set(SESSION_STORE_PREFIX + session.jti, '1', this.ttl * 1000);
        if (session.userId) await this.addUserSession(session.userId, session.jti);
      }
    }
    return token;
  }

  /** Verify and decode a session token (signature/decryption + expiry only).
   *
   * With a `store` configured this does NOT check the server-side record —
   * a revoked session still passes. Use `verifySessionAsync` on the request
   * path so revocation is honored.
   */
  verifySession(token: string): SessionData | null {
    const data = this.verifySessionUnrecorded(token);
    // Runtime access evidence: this request read the session (not proof it
    // was enforced, so it never counts as a guard on its own).
    recordAccessCheck('session-read', data !== null);
    return data;
  }

  private verifySessionUnrecorded(token: string): SessionData | null {
    const data = this.decodeToken(token);
    if (!data) return null;
    // Every session this manager issues carries numeric iat/expiresAt; a
    // payload without them was not minted by createSession.
    if (typeof data.iat !== 'number' || typeof data.expiresAt !== 'number') return null;
    if (data.expiresAt < Date.now()) return null;
    return data;
  }

  /** Verify a token and, when a `store` is configured, its server-side record. */
  async verifySessionAsync(token: string): Promise<SessionData | null> {
    const data = this.verifySession(token);
    if (!data) return null;
    if (this.store) {
      if (!data.jti) return null;
      const record = await this.store.get(SESSION_STORE_PREFIX + data.jti);
      if (record === null) return null;
      // A global revocation (incident) kills everything issued before it.
      const globalEpoch = Number(await this.store.get(GLOBAL_SESSION_EPOCH_KEY));
      if (globalEpoch && (typeof data.iat !== 'number' || data.iat <= globalEpoch)) return null;
      if (data.userId) {
        // Sessions issued before the user's last permission change are dead,
        // even one whose record survived (e.g. issued by another instance).
        const epoch = Number(await this.store.get(USER_EPOCH_PREFIX + data.userId));
        // <=: a session issued in the same millisecond as the change predates it.
        if (epoch && (typeof data.iat !== 'number' || data.iat <= epoch)) return null;
      }
    }
    return data;
  }

  /**
   * ROADMAP-2 goal 142: call whenever a user's roles or permissions change
   * (demotion, removal from a tenant, account lock). Every session the user
   * holds stops verifying at once; they sign in again and get a session that
   * carries the new permissions. Needs a `store` — stateless cookies cannot
   * be revoked, so this throws without one instead of silently doing nothing.
   */
  async onPermissionsChanged(userId: string): Promise<void> {
    if (!this.store) {
      throw new Error('onPermissionsChanged: session revocation needs a server-side session store (AuthConfig.store)');
    }
    await this.store.set(USER_EPOCH_PREFIX + userId, String(Date.now()), this.ttl * 1000);
    await this.revokeAllForUser(userId);
  }

  /** The session cookie's name: `__Host-pledge_session` whenever it is Secure, Path=/ and has no Domain. */
  get sessionCookieName(): string {
    return this.cookieName;
  }

  /**
   * The session token from a raw `Cookie` header (web `Request` handlers:
   * `sessions.sessionToken(request.headers.get('cookie'))`), under the name
   * this manager issues — so a handler does not hard-code `__pledge_session`
   * and miss the `__Host-` cookie.
   */
  sessionToken(cookieHeader: string | null | undefined): string | null {
    for (const part of (cookieHeader ?? '').split(';')) {
      const eq = part.indexOf('=');
      if (eq > 0 && part.slice(0, eq).trim() === this.cookieName) {
        const value = part.slice(eq + 1).trim();
        return value || null;
      }
    }
    return null;
  }

  /** Read session from request cookies (see `verifySession`). */
  getSession(req: PledgeRequest): SessionData | null {
    const token = req.cookies[this.cookieName];
    if (!token) return null;
    return this.verifySession(token);
  }

  /** Read session from request cookies, honoring server-side revocation. */
  async getSessionAsync(req: PledgeRequest): Promise<SessionData | null> {
    const token = req.cookies[this.cookieName];
    if (!token) return null;
    return this.verifySessionAsync(token);
  }

  /**
   * Revoke a single session by its token (or jti). No-op without a `store` —
   * stateless tokens cannot be individually revoked. Returns whether a
   * session record existed.
   */
  async revokeSession(tokenOrJti: string): Promise<boolean> {
    if (!this.store) return false;
    const jti = tokenOrJti.includes('.')
      ? this.verifySession(tokenOrJti)?.jti
      : tokenOrJti;
    if (!jti) return false;
    const key = SESSION_STORE_PREFIX + jti;
    const existed = (await this.store.get(key)) !== null;
    await this.store.delete(key);
    return existed;
  }

  /**
   * Revoke every recorded session for a user (logout-all-devices, credential
   * compromise). No-op without a `store`.
   */
  async revokeAllForUser(userId: string): Promise<void> {
    if (!this.store) return;
    return this.serializeUser(userId, () => this.revokeAllForUserUnlocked(userId));
  }

  private async revokeAllForUserUnlocked(userId: string): Promise<void> {
    if (!this.store) return;
    const indexKey = USER_SESSIONS_PREFIX + userId;
    const raw = await this.store.get(indexKey);
    if (raw) {
      try {
        const jtis = JSON.parse(raw) as string[];
        await Promise.all(jtis.map((j) => this.store!.delete(SESSION_STORE_PREFIX + j)));
      } catch {
        /* corrupted index — drop it below */
      }
    }
    await this.store.delete(indexKey);
  }

  /**
   * Per-user lock for the session index's read-modify-write: without it two
   * concurrent logins both read the same list and one jti is lost, so
   * `revokeAllForUser` would miss that session. (In-process only, like
   * `AccountLockoutManager`.)
   */
  private userLocks = new Map<string, Promise<unknown>>();

  private serializeUser<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.userLocks.get(userId) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.userLocks.set(userId, tail);
    void tail.then(() => {
      if (this.userLocks.get(userId) === tail) this.userLocks.delete(userId);
    });
    return run;
  }

  private addUserSession(userId: string, jti: string): Promise<void> {
    return this.serializeUser(userId, async () => {
      const store = this.store;
      if (!store) return;
      const indexKey = USER_SESSIONS_PREFIX + userId;
      let jtis: string[] = [];
      const raw = await store.get(indexKey);
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as unknown;
          if (Array.isArray(parsed)) jtis = parsed.filter((j): j is string => typeof j === 'string');
        } catch {
          jtis = [];
        }
      }
      // Prune jtis whose session record has expired or been revoked, so the
      // index does not grow for the life of the account.
      const live = await Promise.all(jtis.map(async (j) => ((await store.get(SESSION_STORE_PREFIX + j)) !== null ? j : null)));
      jtis = live.filter((j): j is string => j !== null && j !== jti);
      jtis.push(jti);
      // Cap the number of concurrent sessions: the oldest are revoked, not
      // just forgotten (a forgotten one would survive revokeAllForUser).
      if (jtis.length > MAX_SESSIONS_PER_USER) {
        const dropped = jtis.splice(0, jtis.length - MAX_SESSIONS_PER_USER);
        await Promise.all(dropped.map((j) => store.delete(SESSION_STORE_PREFIX + j)));
      }
      await store.set(indexKey, JSON.stringify(jtis), this.ttl * 1000);
    });
  }

  /** Generate Set-Cookie header for a new session.
   *
   * With a `store` configured, prefer `issueSessionCookie` — tokens created
   * here have no server-side record and fail `verifySessionAsync`.
   */
  sessionCookie(data: SessionData): string {
    const token = this.createSession(data);
    return this.buildCookie(token, this.ttl);
  }

  /** Create a session, record it server-side, and return the Set-Cookie header. */
  async issueSessionCookie(data: SessionData): Promise<string> {
    const token = await this.issueSession(data);
    return this.buildCookie(token, this.ttl);
  }

  /** Generate Set-Cookie header to destroy session */
  destroyCookie(): string {
    return this.buildCookie('', 0);
  }

  /**
   * Destroy the session server-side AND return the clearing Set-Cookie
   * header — real logout when a `store` is configured. Pass the raw cookie
   * token (or null); without a `store` only the cookie is cleared.
   */
  async destroySession(oldToken: string | null): Promise<string> {
    if (oldToken) await this.revokeSession(oldToken);
    return this.destroyCookie();
  }

  /**
   * Regenerate the session on privilege change (login, role change, MFA enroll).
   * Destroys the old token's validity by issuing a fresh token with new random
   * material. The caller should set the returned Set-Cookie header.
   * This defends against session fixation: a pre-auth cookie value becomes
   * useless after login because the signed payload (and thus the signature)
   * changes completely.
   */
  regenerateSession(oldToken: string | null, data: SessionData): string {
    // Discard the old token entirely — we mint a new one with fresh expiresAt.
    void oldToken;
    return this.sessionCookie(withoutJti(data));
  }

  /**
   * Regenerate with real revocation: the old token's server-side record is
   * deleted (when a `store` is configured) before the new one is issued, so
   * a captured pre-auth token stops working immediately — not just when it
   * expires. Prefer this over `regenerateSession` on login/privilege change.
   */
  async regenerateSessionAsync(oldToken: string | null, data: SessionData): Promise<string> {
    if (oldToken) await this.revokeSession(oldToken);
    // A fresh jti: reusing the old one (e.g. `data` came from verifySession)
    // would re-create the record just revoked and revive the old token.
    return this.issueSessionCookie(withoutJti(data));
  }

  private buildCookie(value: string, maxAge: number): string {
    const parts = [
      `${this.cookieName}=${value}`,
      `Max-Age=${maxAge}`,
      `Path=${this.cookieOpts.path ?? '/'}`,
    ];
    if (this.cookieOpts.httpOnly) parts.push('HttpOnly');
    if (this.cookieOpts.secure) parts.push('Secure');
    if (this.cookieOpts.sameSite) parts.push(`SameSite=${this.cookieOpts.sameSite}`);
    if (this.cookieOpts.domain) parts.push(`Domain=${this.cookieOpts.domain}`);
    return parts.join('; ');
  }

  private sign(data: string): string {
    return createHmac('sha256', this.secret).update(data).digest('base64url');
  }

  private signWith(secret: string, data: string): string {
    return createHmac('sha256', secret).update(data).digest('base64url');
  }

  // AES-256-GCM keys derived from each accepted secret. Derived lazily so
  // non-encrypting deployments never pay the scrypt cost.
  private encryptionKeys(): Buffer[] {
    const ring = [this.secret, ...this.previousSecrets];
    const id = createHmac('sha256', 'pledge-keyring-id').update(ring.join('\u0000')).digest('hex');
    if (this.encKeys && this.encKeysFor !== id) {
      for (const k of this.encKeys) k.fill(0);
      this.encKeys = null;
    }
    if (!this.encKeys) {
      this.encKeysFor = id;
      this.encKeys = ring.map((s) =>
        scryptSync(s, ENC_KEY_SALT, 32, SCRYPT_PARAMS),
      );
    }
    return this.encKeys;
  }

  private encodeToken(payload: SessionData): string {
    if (!this.encrypt) {
      const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
      return `${encoded}.${this.sign(purposeBound('session', encoded))}`;
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKeys()[0], iv);
    const ct = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
    return [
      ENCRYPTED_PREFIX,
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      ct.toString('base64url'),
    ].join('.');
  }

  private decodeToken(token: string): SessionData | null {
    const parts = token.split('.');
    if (parts[0] === ENCRYPTED_PREFIX) {
      // e1.<iv>.<tag>.<ct>
      if (parts.length !== 4 || !this.encrypt) return null;
      const [, ivB64, tagB64, ctB64] = parts;
      for (const key of this.encryptionKeys()) {
        try {
          const tag = Buffer.from(tagB64, 'base64url');
          // Full 128-bit tags only: GCM would otherwise accept a truncated
          // (down to 4-byte) tag, making forgery far cheaper.
          if (tag.length !== 16) return null;
          const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'), {
            authTagLength: 16,
          });
          decipher.setAuthTag(tag);
          const pt = Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64url')), decipher.final()]);
          return JSON.parse(pt.toString('utf8')) as SessionData;
        } catch {
          /* wrong key or tampered — try the next accepted secret */
        }
      }
      return null;
    }
    if (parts.length !== 2) return null;
    const [encoded, signature] = parts;
    const sigBuf = Buffer.from(signature);
    for (const secret of [this.secret, ...this.previousSecrets]) {
      const expBuf = Buffer.from(this.signWith(secret, purposeBound('session', encoded)));
      if (sigBuf.length === expBuf.length && timingSafeEqual(sigBuf, expBuf)) {
        try {
          return JSON.parse(Buffer.from(encoded, 'base64url').toString()) as SessionData;
        } catch {
          return null;
        }
      }
    }
    return null;
  }
}

/**
 * Password hashing utilities using scrypt (memory-hard key derivation).
 *
 * A single unsalted-stretch HMAC was previously used here, which is not a
 * password hash at all — stolen hashes could be brute-forced at billions of
 * guesses/sec. scrypt with N=2^15 is memory-hard and CPU-expensive per guess.
 *
 * The stored format is self-describing so parameters can evolve without
 * invalidating existing hashes: `scrypt$N$r$p$saltHex$hashHex`.
 */

// N must be a power of two. 2^15 (32768) is a common interactive-login cost.
const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
// scrypt needs roughly 128 * N * r bytes; raise maxmem above the 32 MB default.
const SCRYPT_MAXMEM = 128 * SCRYPT_N * SCRYPT_R * 2;

function withoutJti(data: SessionData): SessionData {
  const { jti: _jti, ...rest } = data;
  return rest;
}

export async function hashPassword(password: string, salt?: string): Promise<string> {
  const saltHex = salt ?? randomBytes(16).toString('hex');
  const derived = await scrypt(password, saltHex, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${saltHex}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4];
  const hashHex = parts[5];
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || !saltHex || !hashHex) {
    return false;
  }
  // A corrupt or truncated hash must not verify: Buffer.from('z', 'hex') is
  // empty, scrypt then derives 0 bytes and timingSafeEqual(empty, empty) is
  // true for any password.
  if (!/^(?:[0-9a-f]{2}){16,}$/i.test(hashHex) || N < 2 || r < 1 || p < 1) return false;
  const expected = Buffer.from(hashHex, 'hex');
  let derived: Buffer;
  try {
    derived = await scrypt(password, saltHex, expected.length, {
      N,
      r,
      p,
      maxmem: 128 * N * r * 2,
    });
  } catch {
    return false;
  }
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

/**
 * Password strength validation result.
 */
export interface PasswordStrengthResult {
  valid: boolean;
  score: number; // 0-4
  issues: string[];
}

/**
 * Validate password strength before hashing.
 * Enforces minimum length, character-class requirements, and rejects common
 * passwords. `validateNewPassword` adds the k-anonymity breached-password
 * check on top (on by default).
 */
export function validatePasswordStrength(password: string): PasswordStrengthResult {
  const issues: string[] = [];
  if (password.length < 12) issues.push('Password must be at least 12 characters long');
  if (password.length > 128) issues.push('Password must be at most 128 characters long');
  if (!/[a-z]/.test(password)) issues.push('Password must contain a lowercase letter');
  if (!/[A-Z]/.test(password)) issues.push('Password must contain an uppercase letter');
  if (!/[0-9]/.test(password)) issues.push('Password must contain a digit');
  if (!/[^a-zA-Z0-9]/.test(password)) issues.push('Password must contain a special character');

  const common = ['password', '12345678', 'qwerty123', 'letmein', 'admin123'];
  if (common.some((c) => password.toLowerCase().includes(c))) {
    issues.push('Password contains a common pattern');
  }

  // Score: 4 minus issues (clamped to 0-4)
  const score = Math.max(0, 4 - issues.length);
  return { valid: issues.length === 0, score, issues };
}

/**
 * Generate a random token (for CSRF, OAuth state, etc.)
 */
export function generateToken(length = 32): string {
  return randomBytes(length).toString('hex');
}

/**
 * Email verification token generation and verification.
 * Tokens are HMAC-signed and carry an expiry, so they can be sent via email
 * links without a server-side store. The token encodes the email and expiry
 * in a signed payload (base64url.signature).
 */
const EMAIL_VERIFICATION_TTL = 24 * 60 * 60; // 24 hours

export function generateVerificationToken(email: string, secret: string, ttlSeconds = EMAIL_VERIFICATION_TTL): string {
  const payload = { email, nonce: generateToken(16), ts: Date.now(), exp: Date.now() + ttlSeconds * 1000 };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', secret).update(purposeBound('email-verification', encoded)).digest('base64url');
  return `${encoded}.${signature}`;
}

export function verifyEmailToken(token: string, secret: string): { email: string; nonce: string } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  const expected = createHmac('sha256', secret).update(purposeBound('email-verification', encoded)).digest('base64url');
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return null;
  if (!timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const data = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as { email: string; nonce: string; exp: number };
    if (data.exp && data.exp < Date.now()) return null;
    return { email: data.email, nonce: data.nonce };
  } catch {
    return null;
  }
}

/**
 * Account lockout manager — tracks failed authentication attempts per
 * identifier (username/email/IP) and locks the account after N failures
 * with exponential backoff. In-memory by default; for multi-instance
 * deployments, back this with a shared store (Redis, KV).
 */
export interface AccountLockoutConfig {
  /** Max failed attempts before lockout (default: 5) */
  maxAttempts?: number;
  /** Base lockout duration in seconds (default: 60) */
  baseLockoutSeconds?: number;
  /** Max lockout duration in seconds (default: 3600 = 1 hour) */
  maxLockoutSeconds?: number;
  /**
   * Shared store for multi-instance deployments. Default: a process-local
   * InMemorySecurityStore — with it, limits are per-worker. Provide a
   * Redis/KV-backed SecurityKeyValueStore for cluster-wide enforcement.
   */
  store?: SecurityKeyValueStore;
}

interface AttemptRecord {
  failures: number;
  lockedUntil: number;
}

export class AccountLockoutManager {
  private store: SecurityKeyValueStore;
  private maxAttempts: number;
  private baseLockoutSeconds: number;
  private maxLockoutSeconds: number;

  constructor(config: AccountLockoutConfig = {}) {
    this.store = config.store ?? new InMemorySecurityStore();
    this.maxAttempts = config.maxAttempts ?? 5;
    this.baseLockoutSeconds = config.baseLockoutSeconds ?? 60;
    this.maxLockoutSeconds = config.maxLockoutSeconds ?? 3600;
  }

  private key(identifier: string): string {
    return `lockout:${identifier}`;
  }

  private async getRecord(identifier: string): Promise<AttemptRecord> {
    const raw = await this.store.get(this.key(identifier));
    if (!raw) return { failures: 0, lockedUntil: 0 };
    try {
      const parsed = JSON.parse(raw) as AttemptRecord;
      return {
        failures: typeof parsed.failures === 'number' ? parsed.failures : 0,
        lockedUntil: typeof parsed.lockedUntil === 'number' ? parsed.lockedUntil : 0,
      };
    } catch {
      return { failures: 0, lockedUntil: 0 };
    }
  }

  /**
   * Serializes read-modify-write cycles per identifier. Without it, N
   * concurrent failed logins all read the same counter and write back
   * failures+1, so an attacker parallelizing guesses is counted once.
   * (In-process only — for multi-instance deployments use a store with
   * atomic semantics, or accept per-worker counting.)
   */
  private locks = new Map<string, Promise<unknown>>();

  private serialize<T>(identifier: string, fn: () => Promise<T>): Promise<T> {
    const key = this.key(identifier);
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.locks.set(key, tail);
    void tail.then(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    });
    return run;
  }

  /** Record a failed attempt for the given identifier. Returns the new lockout state. */
  recordFailure(identifier: string): Promise<{ locked: boolean; lockedUntil: number }> {
    return this.serialize(identifier, async () => {
      const rec = await this.getRecord(identifier);
      rec.failures += 1;
      if (rec.failures >= this.maxAttempts) {
        // Exponential backoff: base * 2^(failures - maxAttempts), capped
        const backoff = Math.min(
          this.baseLockoutSeconds * Math.pow(2, rec.failures - this.maxAttempts),
          this.maxLockoutSeconds,
        );
        rec.lockedUntil = Date.now() + backoff * 1000;
      }
      await this.store.set(this.key(identifier), JSON.stringify(rec), this.maxLockoutSeconds * 1000);
      return { locked: rec.failures >= this.maxAttempts, lockedUntil: rec.lockedUntil };
    });
  }

  /** Record a successful authentication — clears the failure counter. */
  recordSuccess(identifier: string): Promise<void> {
    return this.serialize(identifier, () => this.store.delete(this.key(identifier)));
  }

  /**
   * Check if the identifier is currently locked out. An expired lockout does
   * NOT clear the failure counter — otherwise every lockout would restart at
   * the base duration and the exponential backoff would never escalate. The
   * counter only clears on success or when the record's TTL lapses.
   */
  async isLocked(identifier: string): Promise<boolean> {
    const rec = await this.getRecord(identifier);
    return rec.lockedUntil > Date.now();
  }

  /** Get remaining attempts before lockout. */
  async remainingAttempts(identifier: string): Promise<number> {
    const rec = await this.getRecord(identifier);
    return Math.max(0, this.maxAttempts - rec.failures);
  }
}

export interface VerifyOAuthStateOptions {
  /** Maximum state age in seconds (default 600). */
  maxAgeSeconds?: number;
  /**
   * The binding secret from the initiating browser's cookie. Required when
   * the state was created with one; a missing or different value fails.
   */
  browserBinding?: string;
  /** Refuse states created without a browser binding (default false, for old states). */
  requireBinding?: boolean;
  /**
   * An absolute URL (e.g. the app's own origin) whose origin absolute
   * redirects may use. Without it only same-origin relative paths pass.
   */
  allowedRedirectBase?: string;
}

function hashOAuthBinding(binding: string): string {
  return createHash('sha256').update(binding).digest('base64url');
}

/**
 * OAuth state validation helper.
 *
 * Pass a per-browser `browserBinding` secret (also set as an HttpOnly cookie)
 * and give it back to `verifyOAuthState`, as `OAuthManager` does, so a state
 * started by an attacker cannot be completed in a victim's browser.
 *
 * @deprecated Use `OAuthManager` (`initiateAuth` / `handleCallback`), which
 * adds PKCE and always binds the state to the browser.
 */
export function createOAuthState(redirect: string, secret: string, browserBinding?: string): string {
  const payload = {
    redirect,
    nonce: generateToken(16),
    ts: Date.now(),
    ...(browserBinding ? { bind: hashOAuthBinding(browserBinding) } : {}),
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', secret).update(purposeBound('oauth-state', encoded)).digest('base64url');
  return `${encoded}.${signature}`;
}

/**
 * Verifies a state from `createOAuthState`. Returns null when the signature,
 * age or browser binding does not check out, or when the redirect is not a
 * same-origin path (or on `allowedRedirectBase`'s origin) — the same open
 * redirect rule as `OAuthManager`.
 *
 * @deprecated Use `OAuthManager.handleCallback`.
 */
export function verifyOAuthState(
  state: string,
  secret: string,
  maxAgeOrOptions: number | VerifyOAuthStateOptions = 600,
): { redirect: string; nonce: string } | null {
  const opts: VerifyOAuthStateOptions = typeof maxAgeOrOptions === 'number' ? { maxAgeSeconds: maxAgeOrOptions } : maxAgeOrOptions;
  const maxAgeSeconds = opts.maxAgeSeconds ?? 600;
  const parts = state.split('.');
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  const expected = createHmac('sha256', secret).update(purposeBound('oauth-state', encoded)).digest('base64url');
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return null;
  if (!timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const data = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as { redirect: string; nonce: string; ts: number; bind?: string };
    // Enforce expiry to prevent replay attacks (the oauth.ts version does this;
    // the index.ts helper previously did not).
    if (typeof data.ts !== 'number' || Date.now() - data.ts > maxAgeSeconds * 1000) return null;
    // Browser binding (login-CSRF defense), as in OAuthManager.handleCallback.
    if (data.bind || opts.requireBinding) {
      if (!data.bind || !opts.browserBinding) return null;
      const a = Buffer.from(hashOAuthBinding(opts.browserBinding));
      const b = Buffer.from(data.bind);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    }
    // Same open-redirect rule as OAuthManager: the signed redirect is still
    // whatever the caller put in, so check it before anyone follows it.
    if (!isSafeRedirect(data.redirect, opts.allowedRedirectBase)) return null;
    return { redirect: data.redirect, nonce: data.nonce };
  } catch {
    return null;
  }
}

/**
 * Require authentication in a route handler — throws if no valid session.
 */
export function requireAuth(session: SessionData | null): SessionData {
  recordAccessCheck('session', !!session);
  if (!session) {
    throw new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return session;
}

/**
 * Require a specific role in a route handler.
 */
export function requireRole(session: SessionData | null, role: string): SessionData {
  const s = requireAuth(session);
  recordAccessCheck('role', s.role === role, role);
  if (s.role !== role) {
    throw new Response(JSON.stringify({ error: 'Forbidden' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return s;
}

export { generateCspHeader, generateCspMetaTag, DEFAULT_CSP, cspMiddleware, type CspDirectives } from './csp';
export { isSafeUrl, createSafeFetch, type SsrfCheckOptions, type SafeFetchOptions } from './ssrf';
export { sanitizeHtml, sanitizeText, stripHtml, sanitizeInput, sanitizeObject } from './xss';
export { AuditLogger, getDefaultAuditLogger, type AuditEntry, type AuditLoggerOptions } from './audit';
export { validateEnv, getPublicEnv, isPublicEnvKey, createEnvGuard, type EnvSchema, type EnvValidationResult } from './env';
export { generateSecurityHeaders, securityHeadersMiddleware, clickjackingHeaders, DEFAULT_SECURITY_HEADERS, DEFAULT_PERMISSIONS_POLICY, type SecurityHeadersOptions } from './security-headers';
export { generateCsrfToken, csrfCookie, validateCsrfToken, validateOrigin, isSameSiteRequest, csrfProtection, createCsrfMiddleware, type CsrfOptions } from './csrf';
export { containsTraversal, safeResolve, isPathSafe, sanitizeRoutePath, createFileSandbox } from './path-traversal';
export { validateRedirect, safeRedirect, toSafeRedirectUrl, type RedirectValidationOptions } from './open-redirect';
export { deepSanitize, safeParse, safeMerge, sanitizeQueryParams, createSafeObject } from './proto-pollution';
export { ApiKeyRotationManager, generateApiKey, hashApiKey, verifyApiKey, type ApiKeyPair, type ApiKeyRecord, type ApiKeyRotationConfig } from './api-key';
export { analyzeRegex, isSafeRegex, safeRegexExec, safeReplace, safeRegexTest, validateWithSafePattern, createSafeRegex, scanForReDoS, type ReDoSAnalysisResult, type ReDoSFinding } from './redos';
export { generateTrustedTypesCSP, generateTrustedTypesCSPHeader, createTrustedTypesPolicy, getTrustedTypesPolicy, trustedHTML, trustedScript, trustedScriptURL, createViolationReporter, type TrustedTypesConfig, type TrustedTypesViolation } from './trusted-types';
export { generateCrossOriginHeaders, generateCORPHeader, generateRouteCrossOriginHeaders, crossOriginMiddleware, corpMiddleware, isCrossOriginIsolated, enableSharedArrayBuffer, type CrossOriginConfig } from './cross-origin';
export { generateReferrerPolicy, generateReferrerPolicyHeaders, referrerPolicyMiddleware, getDefaultReferrerPolicy, type ReferrerPolicyValue, type ReferrerPolicyConfig } from './referrer-policy';
export { generatePermissionPolicy, generatePermissionPolicyHeaders, generatePermissionPolicyValue, permissionPolicyMiddleware, getRestrictedFeatures, getDefaultDisabledPermissions, allowPermission, type PermissionPolicyConfig, type PermissionPolicyDirective } from './permissions-policy';
export { generatePKCE, createOAuthStateParam, verifyOAuthStateParam, buildAuthorizeUrl, exchangeCodeForTokens, refreshAccessToken, fetchUserInfo, needsRefresh, ensureValidTokens, OAuthManager, OAUTH_BINDING_COOKIE, type OAuthManagerOptions, type OAuthProviderConfig, type OAuthTokens, type OAuthUserInfo, type PKCEChallenge } from './oauth';
export { signJWT, verifyJWT, decodeJWT, generateKeyPair, generateECKeyPair, JWKSManager, createTokenPair, type JWTAlgorithm, type JWTPayload, type JWTSignOptions, type JWTVerifyOptions, type KeyPair } from './jwt';
export { generateTOTPSecret, generateTOTPCode, verifyTOTP, generateTOTPURI, enrollTOTP, generateBackupCodes, verifyBackupCode, consumeBackupCode, TotpReplayGuard, type TOTPConfig, type TOTPEnrollment } from './totp';
export { generateChallenge, generateRegistrationOptions, generateAuthenticationOptions, verifyRegistrationResponse, verifyAuthenticationResponse, getConditionalUIOptions, isWebAuthnSupported, isConditionalUISupported, type WebAuthnConfig, type WebAuthnCredential } from './webauthn';
export { RBACManager, createUsePermissions, COMMON_ROLES, type RoleDefinition, type RouteRoleConfig, type RBACContext, type RouteRoleMap } from './rbac';
export { ABACEvaluator, conditions, createPolicy, allowRule, denyRule, type ABACContext, type ABACCondition, type ABACRule, type ABACPolicy } from './abac';
export { ApiKeyManager, type ApiKeyScope, type ApiKeyRateLimit, type ManagedApiKeyRecord, type CreateApiKeyOptions, type ApiKeyValidationResult } from './api-key-management';
export { generateSPMetadata, generateAuthnRequest, parseSAMLResponse, verifySAMLSignature, generateLogoutRequest, type SAMLConfig, type SAMLAuthnRequest, type SAMLUserInfo } from './saml';
export { createXmlCryptoVerifier } from './saml-xmlcrypto';
export { InMemorySecurityStore, createSecurityStore, type SecurityKeyValueStore } from './security-store';
export { createSessionManager, resolveSessionStore, type SessionManagerOptions, type SessionStoreConfig } from './session-factory';
export { checkStepUp, requireStepUp, markStepUp, StepUpRequiredError, STRONG_AUTH_METHODS, type StepUpPolicy, type StepUpResult, type StepUpSession } from './step-up';
export { defineAuth, passwordResetTokens, OAUTH_PRESETS, type AuthPresetConfig, type AuthProviderConfig, type OAuthPresetName, type ResolvedAuth, type PasswordResetTokens } from './presets';
export { CredentialStuffingDetector, checkBreachedPassword, NewDeviceNotifier, truncateIp, validateNewPassword, type CredentialStuffingOptions, type StuffingVerdict, type BreachedPasswordOptions, type BreachedPasswordResult, type LoginDevice, type NewDeviceNotice, type NewDeviceNotifierOptions, type NewPasswordOptions, type NewPasswordResult } from './account-takeover';
