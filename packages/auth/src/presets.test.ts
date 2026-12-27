import { describe, expect, it } from 'vitest';
import { generateTOTPCode } from './totp';
import { defineAuth, passwordResetTokens } from './presets';

const env = { PLEDGE_SESSION_SECRET: 'x'.repeat(48) };

describe('auth presets — defineAuth (ROADMAP goal 66)', () => {
  it('passkeys only by default: no password exists unless the app opts in', async () => {
    const auth = await defineAuth({ origin: 'https://app.example.com' }, env);
    expect(auth.features).toEqual({
      password: false, oauth: [], mfa: false, mfaRequired: false, passkeys: true, passwordReset: false, lockout: true,
      primary: 'passkeys', passwordless: true,
    });
    expect(auth.password).toBeNull();
    expect(auth.passkeys!.config).toMatchObject({ rpId: 'app.example.com', origin: 'https://app.example.com', userVerification: 'required' });
    const token = auth.sessions.createSession({ userId: 'u1' });
    expect(auth.sessions.verifySession(token)?.userId).toBe('u1');
    expect(auth.oauth).toBeNull();
  });

  it('the default needs an origin, and the error says how to opt into passwords', async () => {
    await expect(defineAuth({}, env)).rejects.toThrow(/default sign-in method is passkeys.*origin.*providers: \['password'\]/s);
    await expect(defineAuth({ passkeys: false }, env)).rejects.toThrow(/no sign-in method/);
    await expect(defineAuth({ providers: [] }, env)).rejects.toThrow(/no sign-in method/);
    await expect(defineAuth({ origin: 'http://app.example.com' }, env)).rejects.toThrow(/https/);
  });

  it('passwords are an explicit opt-in, and then passkeys are off unless asked for', async () => {
    const auth = await defineAuth({ providers: ['password'] }, env);
    expect(auth.features).toMatchObject({ password: true, passkeys: false, primary: 'password', passwordless: false, lockout: true });
    const hash = await auth.password!.hash('correct horse battery staple');
    expect(await auth.password!.verify('correct horse battery staple', hash)).toBe(true);
    const both = await defineAuth({ providers: ['password'], passkeys: true, origin: 'https://app.example.com' }, env);
    expect(both.features).toMatchObject({ password: true, passkeys: true, primary: 'passkeys', passwordless: false });
    const oauthOnly = await defineAuth({ providers: [{ id: 'github', clientId: 'a', clientSecret: 'b', redirectUri: 'https://x.test/cb' }] }, env);
    expect(oauthOnly.features).toMatchObject({ password: false, passkeys: false, primary: 'oauth', passwordless: true });
  });

  it('resolves providers, MFA, passkeys and password reset from config alone (no IdP calls)', async () => {
    const auth = await defineAuth({
      appName: 'Acme Admin',
      origin: 'https://admin.acme.test',
      providers: [
        'password',
        { id: 'github', clientId: 'gh', clientSecret: 'ghs', redirectUri: 'https://admin.acme.test/auth/github/callback' },
        { id: 'corp', clientId: 'c', clientSecret: 's', redirectUri: 'https://admin.acme.test/cb', authorizeUrl: 'https://sso.acme.test/authorize', tokenUrl: 'https://sso.acme.test/token', scopes: ['openid'] },
      ],
      mfa: { required: true },
      passkeys: true,
      passwordReset: { ttlSeconds: 600 },
    }, env);
    expect(auth.features).toMatchObject({ password: true, oauth: ['github', 'corp'], mfa: true, mfaRequired: true, passkeys: true, passwordReset: true });
    expect(auth.oauth!.getProvider('github')).toMatchObject({ authorizeUrl: 'https://github.com/login/oauth/authorize', pkceRequired: true });
    expect(auth.oauth!.getProvider('corp')?.tokenUrl).toBe('https://sso.acme.test/token');

    const enrollment = auth.mfa!.enroll('ada@acme.test');
    expect(enrollment.uri).toContain('Acme%20Admin');
    const now = Date.now();
    const code = generateTOTPCode(enrollment.secret, now);
    expect(await auth.mfa!.verify(enrollment.secret, code, now)).toBe(true);
    expect(await auth.mfa!.verify(enrollment.secret, code, now)).toBe(false); // replay rejected

    expect(auth.passkeys!.config).toMatchObject({ rpId: 'admin.acme.test', rpName: 'Acme Admin', origin: 'https://admin.acme.test', userVerification: 'required' });
    const reg = auth.passkeys!.registrationOptions({ id: 'u1', name: 'ada' }) as { publicKey: { rp: { id: string } } };
    expect(reg.publicKey.rp.id).toBe('admin.acme.test');
  });

  it('password reset tokens expire and are single-use (bound to the current password hash)', () => {
    let t = 1_000_000;
    const tokens = passwordResetTokens('k'.repeat(40), 600, () => t);
    const token = tokens.create('u1', 'hash-v1');
    expect(tokens.verify(token, 'hash-v1')).toBe('u1');
    expect(tokens.verify(token, 'hash-v2')).toBeNull(); // password already changed → used
    expect(tokens.verify(token.replace(/^./, (c) => (c === 'e' ? 'f' : 'e')), 'hash-v1')).toBeNull();
    t += 601_000;
    expect(tokens.verify(token, 'hash-v1')).toBeNull();
    expect(() => passwordResetTokens('short')).toThrow(/32/);
  });

  it('refuses unsafe or incomplete configs', async () => {
    await expect(defineAuth({ providers: ['password'] }, {})).rejects.toThrow(/secret/);
    await expect(defineAuth({ providers: [{ id: 'github', clientId: 'a', clientSecret: 'b', redirectUri: 'http://evil.example/cb' }] }, env)).rejects.toThrow(/https/);
    await expect(defineAuth({ providers: [{ id: 'nope', clientId: 'a', clientSecret: 'b', redirectUri: 'https://x.test/cb' } as never] }, env)).rejects.toThrow(/authorizeUrl/);
    await expect(defineAuth({ providers: ['password'], passkeys: true }, env)).rejects.toThrow(/origin/);
    await expect(defineAuth({ providers: ['password'], passkeys: { origin: 'http://app.example.com' } }, env)).rejects.toThrow(/https/);
    await expect(defineAuth({ providers: [{ id: 'github', clientId: 'a', clientSecret: 'b', redirectUri: 'https://x.test/cb' }], passwordReset: true }, env)).rejects.toThrow(/password/);
    const local = await defineAuth({ providers: [{ id: 'github', clientId: 'a', clientSecret: 'b', redirectUri: 'http://localhost:3000/cb' }] }, env);
    expect(local.features.oauth).toEqual(['github']);
  });
});
