import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  SessionManager,
  OAuthManager,
  generateVerificationToken,
  verifyEmailToken,
  createOAuthState,
  verifyOAuthState,
  createOAuthStateParam,
  verifyOAuthStateParam,
  requireAuth,
} from './index';

// One secret for everything, as `defineAuth` wires it.
const SECRET = 'shared-secret-shared-secret-shared-secret';

function issueEveryKind(): Record<string, string> {
  const oauth = new OAuthManager(SECRET);
  oauth.registerProvider({
    name: 'gh',
    authorizeUrl: 'https://idp.test/authorize',
    tokenUrl: 'https://idp.test/token',
    clientId: 'c',
    clientSecret: 's',
    redirectUri: 'https://app.test/cb',
    scopes: [],
  });
  return {
    session: new SessionManager({ secret: SECRET }).createSession({ userId: 'u1' }),
    oauthManagerState: oauth.initiateAuth('gh', '/').state,
    oauthStateParam: createOAuthStateParam('gh', '/', 'verifier', SECRET),
    oauthState: createOAuthState('/', SECRET),
    emailVerification: generateVerificationToken('a@b.test', SECRET),
  };
}

describe('signed tokens only verify for the purpose they were signed for', () => {
  it('an OAuth state copied from a login redirect is not a session (auth bypass)', () => {
    const sm = new SessionManager({ secret: SECRET });
    const { oauthManagerState } = issueEveryKind();
    const session = sm.verifySession(oauthManagerState);
    expect(session).toBeNull();
    expect(() => requireAuth(session)).toThrow();
  });

  it('no other token kind verifies as a session', () => {
    const sm = new SessionManager({ secret: SECRET });
    const { session, ...others } = issueEveryKind();
    expect(sm.verifySession(session)).not.toBeNull();
    for (const [kind, token] of Object.entries(others)) {
      expect(sm.verifySession(token), kind).toBeNull();
    }
  });

  it('no other token kind verifies as an email-verification token or OAuth state', () => {
    const t = issueEveryKind();
    expect(verifyEmailToken(t.emailVerification, SECRET)).not.toBeNull();
    expect(verifyOAuthState(t.oauthState, SECRET)).not.toBeNull();
    expect(verifyOAuthStateParam(t.oauthStateParam, SECRET)).not.toBeNull();
    for (const [kind, token] of Object.entries(t)) {
      if (kind !== 'emailVerification') expect(verifyEmailToken(token, SECRET), kind).toBeNull();
      if (kind !== 'oauthState') expect(verifyOAuthState(token, SECRET), kind).toBeNull();
      if (kind !== 'oauthStateParam' && kind !== 'oauthManagerState') {
        expect(verifyOAuthStateParam(token, SECRET), kind).toBeNull();
      }
    }
  });

  it('a payload signed without a purpose (the pre-fix format) is refused', () => {
    const encoded = Buffer.from(JSON.stringify({ userId: 'admin', iat: Date.now(), expiresAt: Date.now() + 60_000 })).toString('base64url');
    const bare = `${encoded}.${createHmac('sha256', SECRET).update(encoded).digest('base64url')}`;
    expect(new SessionManager({ secret: SECRET }).verifySession(bare)).toBeNull();
  });
});

describe('legacy createOAuthState / verifyOAuthState (PJK-14)', () => {
  it('refuses redirects that leave the origin, like OAuthManager', () => {
    for (const bad of ['https://evil.test/', '//evil.test/x', '/\\evil.test', 'javascript:alert(1)']) {
      expect(verifyOAuthState(createOAuthState(bad, SECRET), SECRET), bad).toBeNull();
    }
    expect(verifyOAuthState(createOAuthState('/account', SECRET), SECRET)).toMatchObject({ redirect: '/account' });
    const abs = createOAuthState('https://app.test/account', SECRET);
    expect(verifyOAuthState(abs, SECRET)).toBeNull();
    expect(verifyOAuthState(abs, SECRET, { allowedRedirectBase: 'https://app.test/' })).toMatchObject({ redirect: 'https://app.test/account' });
  });

  it('binds the state to the initiating browser when a binding is given', () => {
    const state = createOAuthState('/', SECRET, 'browser-secret');
    expect(verifyOAuthState(state, SECRET)).toBeNull();
    expect(verifyOAuthState(state, SECRET, { browserBinding: 'other-browser' })).toBeNull();
    expect(verifyOAuthState(state, SECRET, { browserBinding: 'browser-secret' })).not.toBeNull();
    // requireBinding refuses an unbound state outright.
    expect(verifyOAuthState(createOAuthState('/', SECRET), SECRET, { requireBinding: true, browserBinding: 'x' })).toBeNull();
  });

  it('still accepts a max age as the third argument', () => {
    const state = createOAuthState('/', SECRET);
    expect(verifyOAuthState(state, SECRET, 600)).not.toBeNull();
    expect(verifyOAuthState(state, SECRET, -1)).toBeNull();
  });
});
