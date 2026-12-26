# pledgestack-auth

Authentication and request-security helpers for PledgeJS: sessions, passwords, JWT, OAuth, WebAuthn, TOTP, SAML, access control, and HTTP security headers.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/auth`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/auth`. Requires Node.js >= 20.

## Usage

`SessionManager` signs session data into a cookie. Add a `store` to make sessions revocable, `encrypt` to hide the payload, and `previousSecrets` to rotate the signing key. A `keyring` (such as `RotatingSecret.keyring()` from `pledgestack/secret`) replaces both secrets and rotates without a restart.

```ts
import { SessionManager, InMemorySecurityStore } from 'pledgestack/auth';

const auth = new SessionManager({
  secret: process.env.AUTH_SECRET!, // at least 32 characters, or the constructor throws
  previousSecrets: [],              // old secrets, accepted for verification only
  encrypt: true,                    // AES-256-GCM payload
  store: new InMemorySecurityStore(), // use a shared store (Redis/KV) across instances
  ttl: 7 * 24 * 60 * 60,            // seconds
});

const setCookie = await auth.issueSessionCookie({ userId: '123', role: 'admin' }); // login
const session = await auth.getSessionAsync(req);           // per request; honors revocation
await auth.regenerateSessionAsync(oldToken, { userId: '123' }); // privilege change
const clearCookie = await auth.destroySession(token);      // logout: revokes, returns Set-Cookie
await auth.revokeAllForUser('123');                        // log out every device
await auth.onPermissionsChanged('123');                    // roles changed; needs a store
```

The sync helpers (`createSession`, `verifySession`, `getSession`, `sessionCookie`, `regenerateSession`) do not consult the store. With a store configured, use `issueSession`, `issueSessionCookie`, `verifySessionAsync`, `getSessionAsync`, and `regenerateSessionAsync`, or revocation is not honored.

To build a store from your own backend, pass `{ get, set, delete }` functions to `createSecurityStore`. `createSessionManager(options)` builds a `SessionManager` from a config block, reads `PLEDGE_SESSION_SECRET` when no secret is given, adds the retired secrets in `PLEDGE_SESSION_PREVIOUS_SECRETS` (comma-separated), and accepts `store: 'memory' | 'redis' | { url, keyPrefix } | SecurityKeyValueStore`. It returns a promise. The Redis stores need `ioredis` or `redis` installed in the app.

## API

All exports come from `pledgestack/auth`. There are no subpaths.

**Sessions and passwords**

- `SessionManager`, `createSessionManager`, `InMemorySecurityStore`, `createSecurityStore`, `resolveSessionStore`
- `revokeAllSessions(store, ttlSeconds?)`: incident response; every `verifySessionAsync` sharing the store rejects sessions issued before now (used by `pledge sessions revoke --all`)
- `hashPassword(password)` / `verifyPassword(password, stored)`: scrypt, stored as `scrypt$N$r$p$salt$hash`
- `validatePasswordStrength`, `validateNewPassword`, `checkBreachedPassword`
- `AccountLockoutManager`, `CredentialStuffingDetector`, `NewDeviceNotifier`, `truncateIp`
- `generateToken`, `generateVerificationToken` / `verifyEmailToken`, `passwordResetTokens`
- `requireAuth(session)`, `requireRole(session, role)`
- Step-up auth: `checkStepUp`, `requireStepUp`, `markStepUp`, `StepUpRequiredError`, `STRONG_AUTH_METHODS`
- `defineAuth(config)`: resolves a preset (password, OAuth providers from `OAUTH_PRESETS`, MFA, passkeys, password reset) into ready services

**Tokens and identity**

- JWT (RS256/384/512, ES256/384/512 only): `signJWT(payload, privateKey, options)`, `verifyJWT(token, publicKey, options)`, `decodeJWT`, `generateKeyPair`, `generateECKeyPair`, `createTokenPair`, `JWKSManager`. All are synchronous. `expiresIn` is in seconds. `verifyJWT` returns the payload or `null`, and accepts only `RS256`/`ES256` unless you pass `algorithms`.
- OAuth 2.1 with PKCE: `OAuthManager`, `generatePKCE`, `buildAuthorizeUrl`, `exchangeCodeForTokens`, `refreshAccessToken`, `fetchUserInfo`, `needsRefresh`, `ensureValidTokens`, `createOAuthStateParam` / `verifyOAuthStateParam`, `OAUTH_BINDING_COOKIE`
- Signed state helper: `createOAuthState(redirect, secret)` / `verifyOAuthState(state, secret, maxAgeSeconds?)`
- WebAuthn: `generateChallenge`, `generateRegistrationOptions(config, options)`, `verifyRegistrationResponse(response, expectedChallenge, config)`, `generateAuthenticationOptions`, `verifyAuthenticationResponse(response, expectedChallenge, credential, config)`, `getConditionalUIOptions`, `isWebAuthnSupported`, `isConditionalUISupported`
- TOTP: `generateTOTPSecret`, `generateTOTPCode`, `verifyTOTP(secret, token)`, `generateTOTPURI`, `enrollTOTP(issuer, account)`, `generateBackupCodes`, `verifyBackupCode`, `consumeBackupCode`, `TotpReplayGuard`
- SAML: `generateSPMetadata(config)`, `generateAuthnRequest`, `parseSAMLResponse(samlResponse, config)`, `verifySAMLSignature(samlResponse, config)`, `generateLogoutRequest`, `createXmlCryptoVerifier` (needs `@node-saml/xml-crypto` and `@xmldom/xmldom` installed)

```ts
import { enrollTOTP, TotpReplayGuard } from 'pledgestack/auth';

const { secret, uri, backupCodes } = enrollTOTP('My App', 'user@example.com');
const guard = new TotpReplayGuard(); // rejects a code that was already used
const ok = await guard.verify(secret, codeFromUser);
```

`verifyTOTP` is pure and does not track used codes. Use `TotpReplayGuard` to block replay.

**Access control and API keys**

- RBAC: `RBACManager` (`defineRole`, `defineRoles`, `configureRoutes`, `hasPermission`, `hasRole`, `canAccessRoute`, `createMiddleware`), `COMMON_ROLES`, `createUsePermissions`
- ABAC: `ABACEvaluator` (`addPolicy`, `evaluate`, `isAllowed`, `createMiddleware`), `createPolicy`, `allowRule`, `denyRule`, `conditions`
- `ApiKeyManager(hashSecret)`: `create`, `validate`, `canAccess`, `rotate`, `revoke`
- `ApiKeyRotationManager`, `generateApiKey`, `hashApiKey`, `verifyApiKey`

```ts
import { RBACManager } from 'pledgestack/auth';

const rbac = new RBACManager();
rbac.defineRoles([
  { name: 'user', permissions: ['read'] },
  { name: 'admin', inherits: 'user', permissions: ['write', 'delete'] },
]);
rbac.hasPermission({ roles: ['admin'], permissions: [] }, 'read'); // true
```

Give `configureRoutes` the rule of each path (`{ '/admin/*': { roles: ['admin'] } }`). A path no rule matches is allowed, unless you create the manager with `{ defaultDeny: true }`.

`canAccessRoute` judges an address as the router does: percent-encoded or not. With languages in the path you must pass them, `new RBACManager({ locales: ['de', 'fr'] })`: only then does `/de/admin` follow the rule of `/admin`. A rule may also name a locale (`/de/admin`, `/[locale]/admin`); when both kinds match, both must allow the visitor. `/*` does not count as naming a locale, so a public `/login` stays public at `/de/login`; `/[slug]` does also match `/de`.

**Request security**

- CSRF: `generateCsrfToken`, `csrfCookie`, `validateCsrfToken(cookieToken, headerToken)`, `validateOrigin`, `isSameSiteRequest`, `csrfProtection(req, options)`, `createCsrfMiddleware(options)`
- Output escaping: `sanitizeHtml`, `sanitizeText`, `stripHtml`, `sanitizeInput`, `sanitizeObject`
- SSRF: `isSafeUrl(url, options)` resolves to `{ safe, reason? }`; `createSafeFetch(options)` returns a `fetch` that checks each URL first
- Open redirects: `validateRedirect(url, options)` returns the URL or `null`; `safeRedirect`, `toSafeRedirectUrl`
- Path traversal: `containsTraversal`, `safeResolve(root, ...segments)` (throws on escape), `isPathSafe`, `sanitizeRoutePath`, `createFileSandbox(root)`
- Prototype pollution: `deepSanitize`, `safeParse`, `safeMerge`, `sanitizeQueryParams`, `createSafeObject`
- ReDoS: `analyzeRegex`, `isSafeRegex`, `createSafeRegex`, `safeRegexExec`, `safeRegexTest`, `safeReplace`, `validateWithSafePattern`, `scanForReDoS(files)`

**Headers**

- `generateSecurityHeaders(options)`, `securityHeadersMiddleware`, `clickjackingHeaders`, `DEFAULT_SECURITY_HEADERS`, `DEFAULT_PERMISSIONS_POLICY`
- CSP: `generateCspHeader(directives)`, `generateCspMetaTag`, `cspMiddleware`, `DEFAULT_CSP`
- Trusted Types: `generateTrustedTypesCSP`, `generateTrustedTypesCSPHeader`, `createTrustedTypesPolicy`, `trustedHTML`, `trustedScript`, `trustedScriptURL`, `createViolationReporter`
- Cross-origin isolation: `generateCrossOriginHeaders`, `generateCORPHeader`, `crossOriginMiddleware`, `corpMiddleware`, `isCrossOriginIsolated`, `enableSharedArrayBuffer`
- `generateReferrerPolicy`, `referrerPolicyMiddleware`, `generatePermissionPolicy`, `permissionPolicyMiddleware`

**Operations**

- `AuditLogger({ filePath, console, maxFileSize, maxFiles })` with `log`, `logAuth`, `logRequest`, `logServerAction`; `getDefaultAuditLogger`
- `validateEnv(schema)` returns `{ valid, errors, values, publicValues }`; `createEnvGuard(schema)` throws on failure; `getPublicEnv`, `isPublicEnvKey`

## Notes

- `csrfProtection` requires a matching cookie and header token on every request except GET, HEAD and OPTIONS. When `Sec-Fetch-Site` is missing or cross-site, it falls back to the Origin check, which only rejects requests when `allowedOrigins` is set.
- `sanitizeHtml` escapes HTML special characters. It does not parse or allow-list markup.
- This package does not export CORS helpers. They are in `pledgestack/server` (`corsMiddleware`, `generateCorsHeaders`).

## License

MIT
