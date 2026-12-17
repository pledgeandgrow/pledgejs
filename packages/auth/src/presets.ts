/**
 * Auth presets (ROADMAP goal 66): `defineAuth({ providers, mfa, passkeys,
 * passwordReset })` — configuration, not code. Resolves to the existing
 * pieces of this package (SessionManager, OAuthManager, TOTP + replay
 * guard, WebAuthn, account lockout) wired with safe defaults. Nothing here
 * calls an identity provider; OAuth endpoints are only URLs until a login
 * flow runs.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  AccountLockoutManager,
  generateToken,
  hashPassword,
  validatePasswordStrength,
  verifyPassword,
  type AccountLockoutConfig,
  type SessionManager,
} from './index';
import { OAuthManager, type OAuthProviderConfig } from './oauth';
import { createSessionManager, type SessionManagerOptions } from './session-factory';
import { enrollTOTP, generateBackupCodes, consumeBackupCode, TotpReplayGuard, type TOTPEnrollment } from './totp';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type WebAuthnConfig,
  type WebAuthnCredential,
} from './webauthn';
import type { SecurityKeyValueStore } from './security-store';

/** Well-known OAuth/OIDC endpoints (public URLs; no request is made here). */
export const OAUTH_PRESETS = {
  google: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    userinfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
    scopes: ['openid', 'email', 'profile'],
  },
  github: {
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    userinfoUrl: 'https://api.github.com/user',
    scopes: ['read:user', 'user:email'],
  },
  microsoft: {
    authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    userinfoUrl: 'https://graph.microsoft.com/oidc/userinfo',
    scopes: ['openid', 'email', 'profile'],
  },
} as const;

export type OAuthPresetName = keyof typeof OAUTH_PRESETS;

export type AuthProviderConfig =
  | 'password'
  | ({ id: OAuthPresetName; clientId: string; clientSecret: string; redirectUri: string; scopes?: string[] })
  | ({ id: string } & Omit<OAuthProviderConfig, 'name'>);

export interface AuthPresetConfig {
  /** Session options (secret falls back to PLEDGE_SESSION_SECRET). */
  session?: SessionManagerOptions;
  /**
   * `'password'` and/or OAuth providers (preset names or full endpoint configs).
   *
   * Leave it out for the default: passkeys only. Passkeys cannot be phished
   * or reused on another site, so they are what you get unless you ask for
   * something else. Passwords are an opt-in: `providers: ['password']`.
   */
  providers?: AuthProviderConfig[];
  /** TOTP second factor. `true` uses the app name as issuer. */
  mfa?: boolean | { issuer?: string; required?: boolean; store?: SecurityKeyValueStore };
  /**
   * WebAuthn passkeys. On by default when `providers` is left out (needs
   * `origin`). `false` turns them off, which then requires `providers`.
   */
  passkeys?: boolean | Partial<WebAuthnConfig>;
  /** Password reset links: signed, expiring, single-use (bound to the current password hash). */
  passwordReset?: boolean | { ttlSeconds?: number };
  /** Account lockout on failed logins (default on). */
  lockout?: false | AccountLockoutConfig;
  /** App name / origin used for MFA issuer and passkey relying party defaults. */
  appName?: string;
  origin?: string;
}

export interface PasswordResetTokens {
  /** Token for a reset link. Invalidated as soon as the password changes. */
  create(userId: string, currentPasswordHash: string): string;
  /** Returns the user id when the token is valid for this password hash. */
  verify(token: string, currentPasswordHash: string): string | null;
}

export interface ResolvedAuth {
  sessions: SessionManager;
  /** Feature summary (for UI and the devtools security panel). */
  features: {
    password: boolean; oauth: string[]; mfa: boolean; mfaRequired: boolean; passkeys: boolean; passwordReset: boolean; lockout: boolean;
    /** The sign-in method to offer first. */
    primary: 'passkeys' | 'oauth' | 'password';
    /** True when no password can sign anyone in. */
    passwordless: boolean;
  };
  password: { hash: typeof hashPassword; verify: typeof verifyPassword; strength: typeof validatePasswordStrength } | null;
  oauth: OAuthManager | null;
  mfa: {
    enroll(account: string): TOTPEnrollment;
    /** Verifies a code once (replays of the same code are rejected). */
    verify(secret: string, code: string, time?: number): Promise<boolean>;
    backupCodes(): string[];
    consumeBackupCode(input: string, codes: string[]): { remaining: string[]; consumed: boolean };
  } | null;
  passkeys: {
    config: WebAuthnConfig;
    registrationOptions(user: { id: string; name: string; displayName?: string }): Record<string, unknown>;
    authenticationOptions(allowCredentials?: string[]): Record<string, unknown>;
    verifyRegistration(response: unknown, challenge: string, userId: string): WebAuthnCredential | null;
    verifyAuthentication(response: unknown, challenge: string, credential: WebAuthnCredential): boolean;
  } | null;
  passwordReset: PasswordResetTokens | null;
  lockout: AccountLockoutManager | null;
}

function b64(s: string): string {
  return Buffer.from(s).toString('base64url');
}

/** Signed, expiring, single-use password reset tokens. */
export function passwordResetTokens(secret: string, ttlSeconds = 3600, now: () => number = Date.now): PasswordResetTokens {
  if (!secret || secret.length < 32) throw new Error('password reset needs a secret of at least 32 characters');
  const fingerprint = (hash: string) => createHash('sha256').update(hash).digest('base64url').slice(0, 22);
  const sign = (payload: string, hash: string) =>
    createHmac('sha256', secret).update(`pledge-reset|${payload}|${fingerprint(hash)}`).digest('base64url');
  return {
    create(userId, currentPasswordHash) {
      const payload = b64(JSON.stringify({ u: userId, exp: now() + ttlSeconds * 1000, n: generateToken(8) }));
      return `${payload}.${sign(payload, currentPasswordHash)}`;
    },
    verify(token, currentPasswordHash) {
      const [payload, sig, extra] = typeof token === 'string' ? token.split('.') : [];
      if (!payload || !sig || extra !== undefined) return null;
      const a = Buffer.from(sig);
      const b = Buffer.from(sign(payload, currentPasswordHash));
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      try {
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { u?: unknown; exp?: unknown };
        if (typeof data.u !== 'string' || typeof data.exp !== 'number' || data.exp < now()) return null;
        return data.u;
      } catch {
        return null;
      }
    },
  };
}

function oauthConfig(p: Exclude<AuthProviderConfig, 'password'>): OAuthProviderConfig {
  const preset = (OAUTH_PRESETS as Record<string, (typeof OAUTH_PRESETS)[OAuthPresetName]>)[p.id];
  const full = p as Partial<OAuthProviderConfig> & { id: string };
  const authorizeUrl = full.authorizeUrl ?? preset?.authorizeUrl;
  const tokenUrl = full.tokenUrl ?? preset?.tokenUrl;
  if (!authorizeUrl || !tokenUrl) throw new Error(`auth: provider "${p.id}" needs authorizeUrl and tokenUrl (or use a preset: ${Object.keys(OAUTH_PRESETS).join(', ')})`);
  for (const [k, v] of Object.entries({ authorizeUrl, tokenUrl, redirectUri: p.redirectUri })) {
    if (typeof v !== 'string' || !v.startsWith('https://')) {
      const local = typeof v === 'string' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(v);
      if (!(k === 'redirectUri' && local)) throw new Error(`auth: provider "${p.id}" ${k} must be an https URL`);
    }
  }
  if (!p.clientId || !p.clientSecret) throw new Error(`auth: provider "${p.id}" needs clientId and clientSecret`);
  return {
    name: p.id,
    authorizeUrl,
    tokenUrl,
    userinfoUrl: full.userinfoUrl ?? preset?.userinfoUrl,
    clientId: p.clientId,
    clientSecret: p.clientSecret,
    redirectUri: p.redirectUri,
    scopes: p.scopes ?? [...(preset?.scopes ?? ['openid', 'email'])],
    pkceRequired: true,
  };
}

/**
 * Resolves an auth preset config into ready-to-use auth services.
 *
 * ```ts
 * // Default: passkeys only. No password exists to phish, leak or reuse.
 * export const auth = await defineAuth({ origin: 'https://app.example.com' });
 *
 * // Passwords are an opt-in, next to passkeys and OAuth:
 * export const auth = await defineAuth({
 *   providers: ['password', { id: 'github', clientId, clientSecret, redirectUri }],
 *   mfa: true,
 *   passkeys: { rpId: 'app.example.com', origin: 'https://app.example.com' },
 *   passwordReset: true,
 * });
 * ```
 */
export async function defineAuth(config: AuthPresetConfig, env: NodeJS.ProcessEnv = process.env): Promise<ResolvedAuth> {
  const sessions = await createSessionManager(config.session ?? {}, env);
  const secret = config.session?.secret ?? env.PLEDGE_SESSION_SECRET!;
  // Passkeys first: with no `providers`, the app signs people in with
  // passkeys and has no password at all. Passwords are an explicit opt-in.
  const passkeysByDefault = config.providers === undefined && config.passkeys !== false;
  if (config.providers === undefined && config.passkeys === false) {
    throw new Error("auth: no sign-in method: passkeys are off and no providers are set. Remove `passkeys: false`, or set providers (e.g. ['password'] or an OAuth provider)");
  }
  if (passkeysByDefault && !(typeof config.passkeys === 'object' ? config.passkeys.origin ?? config.origin : config.origin)) {
    throw new Error(
      "auth: the default sign-in method is passkeys, and passkeys need an origin: set `origin: 'https://app.example.com'`. " +
        "To use passwords instead, opt in with `providers: ['password']`",
    );
  }
  if (Array.isArray(config.providers) && config.providers.length === 0 && !config.passkeys) {
    throw new Error('auth: no sign-in method: providers is empty and passkeys are not enabled');
  }
  const providers = config.providers ?? [];
  const hasPassword = providers.includes('password');
  const oauthProviders = providers.filter((p): p is Exclude<AuthProviderConfig, 'password'> => p !== 'password');
  const ids = new Set<string>();
  for (const p of oauthProviders) {
    if (ids.has(p.id)) throw new Error(`auth: duplicate provider "${p.id}"`);
    ids.add(p.id);
  }

  let oauth: OAuthManager | null = null;
  if (oauthProviders.length) {
    oauth = new OAuthManager(secret);
    for (const p of oauthProviders) oauth.registerProvider(oauthConfig(p));
  }

  const appName = config.appName ?? 'PledgeStack app';
  let mfa: ResolvedAuth['mfa'] = null;
  if (config.mfa) {
    const opts = config.mfa === true ? {} : config.mfa;
    const guard = new TotpReplayGuard(opts.store);
    const issuer = opts.issuer ?? appName;
    mfa = {
      enroll: (account) => enrollTOTP(issuer, account),
      verify: (s, code, time) => guard.verify(s, code, time),
      backupCodes: () => generateBackupCodes(),
      consumeBackupCode,
    };
  }

  let passkeys: ResolvedAuth['passkeys'] = null;
  if (config.passkeys || passkeysByDefault) {
    const p = typeof config.passkeys === 'object' ? config.passkeys : {};
    const origin = p.origin ?? config.origin;
    if (!origin) throw new Error('auth: passkeys need an origin (passkeys.origin or origin)');
    const url = new URL(origin);
    if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw new Error('auth: passkeys require an https origin');
    const wa: WebAuthnConfig = { rpName: p.rpName ?? appName, rpId: p.rpId ?? url.hostname, origin: url.origin, userVerification: p.userVerification ?? 'required', timeout: p.timeout };
    passkeys = {
      config: wa,
      registrationOptions: (user) => generateRegistrationOptions(wa, { userId: user.id, username: user.name, displayName: user.displayName }),
      authenticationOptions: (allow) => generateAuthenticationOptions(wa, { allowCredentials: allow }),
      verifyRegistration: (response, challenge, userId) => verifyRegistrationResponse(response, challenge, wa, { userId }),
      verifyAuthentication: (response, challenge, credential) => verifyAuthenticationResponse(response, challenge, credential, wa),
    };
  }

  let passwordReset: PasswordResetTokens | null = null;
  if (config.passwordReset) {
    if (!hasPassword) throw new Error("auth: passwordReset needs the 'password' provider");
    const ttl = config.passwordReset === true ? 3600 : config.passwordReset.ttlSeconds ?? 3600;
    passwordReset = passwordResetTokens(secret, ttl);
  }

  const lockout = config.lockout === false ? null : new AccountLockoutManager(config.lockout ?? {});
  const mfaRequired = typeof config.mfa === 'object' && config.mfa.required === true;

  return {
    sessions,
    features: {
      password: hasPassword,
      oauth: oauthProviders.map((p) => p.id),
      mfa: mfa !== null,
      mfaRequired,
      passkeys: passkeys !== null,
      passwordReset: passwordReset !== null,
      lockout: lockout !== null,
      primary: passkeys !== null ? 'passkeys' : oauthProviders.length ? 'oauth' : 'password',
      passwordless: !hasPassword,
    },
    password: hasPassword ? { hash: hashPassword, verify: verifyPassword, strength: validatePasswordStrength } : null,
    oauth,
    mfa,
    passkeys,
    passwordReset,
    lockout,
  };
}
