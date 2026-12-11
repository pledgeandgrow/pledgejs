import { describe, it, expect, vi, afterEach } from 'vitest';
import { OAuthManager } from './oauth';

function provider(withUserinfo = true) {
  return {
    name: 'p',
    authorizeUrl: 'https://idp.example/auth',
    tokenUrl: 'https://idp.example/token',
    clientId: 'c',
    clientSecret: 's',
    redirectUri: 'https://app.example/cb',
    scopes: ['openid'],
    ...(withUserinfo ? { userinfoUrl: 'https://idp.example/userinfo' } : {}),
  };
}

function stubFetch(userinfo: Record<string, unknown>) {
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).includes('userinfo')) {
      return new Response(JSON.stringify(userinfo), { status: 200 });
    }
    return new Response(
      JSON.stringify({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 }),
      { status: 200 },
    );
  });
}

describe('OAuthManager requireEmailVerified', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('rejects when the IdP reports email_verified: false', async () => {
    const m = new OAuthManager('secret-secret-secret', { requireEmailVerified: true });
    m.registerProvider(provider());
    const { state, browserBinding } = m.initiateAuth('p', '/dash');
    stubFetch({ sub: 'u1', email: 'a@b.c', email_verified: false });
    await expect(m.handleCallback('p', 'code', state, browserBinding)).rejects.toThrow(/unverified/);
  });

  it('accepts when the IdP reports email_verified: true', async () => {
    const m = new OAuthManager('secret-secret-secret', { requireEmailVerified: true });
    m.registerProvider(provider());
    const { state, browserBinding } = m.initiateAuth('p', '/dash');
    stubFetch({ sub: 'u1', email: 'a@b.c', email_verified: true });
    const { userInfo } = await m.handleCallback('p', 'code', state, browserBinding);
    expect(userInfo.emailVerified).toBe(true);
  });

  it('does not reject providers that omit the claim entirely', async () => {
    const m = new OAuthManager('secret-secret-secret', { requireEmailVerified: true });
    m.registerProvider(provider());
    const { state, browserBinding } = m.initiateAuth('p', '/dash');
    stubFetch({ sub: 'u1', email: 'a@b.c' }); // no email_verified claim (e.g. GitHub)
    const { userInfo } = await m.handleCallback('p', 'code', state, browserBinding);
    expect(userInfo.emailVerified).toBe(false);
  });

  it('default is enforce-on: an IdP-verified unverified email rejects without explicit options', async () => {
    // SECURITY-100 C-24: requireEmailVerified defaults to true — an IdP that
    // reports email_verified: false must not authenticate by default.
    const m = new OAuthManager('secret-secret-secret');
    m.registerProvider(provider());
    const { state, browserBinding } = m.initiateAuth('p', '/dash');
    stubFetch({ sub: 'u1', email: 'a@b.c', email_verified: false });
    await expect(m.handleCallback('p', 'code', state, browserBinding)).rejects.toThrow(/unverified/);
  });

  it('explicit manager opt-out surfaces unverified emails without rejecting', async () => {
    const m = new OAuthManager('secret-secret-secret', { requireEmailVerified: false });
    m.registerProvider(provider());
    const { state, browserBinding } = m.initiateAuth('p', '/dash');
    stubFetch({ sub: 'u1', email: 'a@b.c', email_verified: false });
    const { userInfo } = await m.handleCallback('p', 'code', state, browserBinding);
    expect(userInfo.emailVerified).toBe(false);
  });

  it('per-provider opt-out wins over the enforce-on manager default', async () => {
    const m = new OAuthManager('secret-secret-secret');
    m.registerProvider({ ...provider(), requireEmailVerified: false });
    const { state, browserBinding } = m.initiateAuth('p', '/dash');
    stubFetch({ sub: 'u1', email: 'a@b.c', email_verified: false });
    const { userInfo } = await m.handleCallback('p', 'code', state, browserBinding);
    expect(userInfo.emailVerified).toBe(false);
  });
});
