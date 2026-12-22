import { describe, it, expect, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { createTokenPair, decodeJWT, generateECKeyPair, generateKeyPair, JWKSManager, signJWT, verifyJWT } from './jwt';

// RSA-2048 key generation is CPU-heavy and can exceed the default 5s timeout
// when the full suite runs many workers in parallel. Give these tests headroom.
vi.setConfig({ testTimeout: 30000 });

describe('JWT', () => {
  describe('generateKeyPair', () => {
    it('generates an RSA key pair', () => {
      const { publicKey, privateKey } = generateKeyPair();
      expect(publicKey).toContain('BEGIN PUBLIC KEY');
      expect(privateKey).toContain('BEGIN PRIVATE KEY');
    });

    it('generates unique key pairs', () => {
      const kp1 = generateKeyPair();
      const kp2 = generateKeyPair();
      expect(kp1.publicKey).not.toBe(kp2.publicKey);
    });
  });

  describe('signJWT and verifyJWT', () => {
    it('signs and verifies a JWT', () => {
      const { publicKey, privateKey } = generateKeyPair();
      const token = signJWT({ sub: 'user123' }, privateKey, { expiresIn: 3600 });
      expect(token.split('.').length).toBe(3);

      const payload = verifyJWT(token, publicKey);
      expect(payload).not.toBeNull();
      expect(payload?.sub).toBe('user123');
    });

    it('rejects tampered token', () => {
      const { publicKey, privateKey } = generateKeyPair();
      const token = signJWT({ sub: 'user123' }, privateKey);
      const tampered = token.slice(0, -5) + 'aaaaa';
      expect(verifyJWT(tampered, publicKey)).toBeNull();
    });

    it('rejects expired token', () => {
      const { publicKey, privateKey } = generateKeyPair();
      const token = signJWT({ sub: 'user123' }, privateKey, { expiresIn: -1 });
      expect(verifyJWT(token, publicKey)).toBeNull();
    });

    it('includes iat and exp claims', () => {
      const { publicKey, privateKey } = generateKeyPair();
      const token = signJWT({ sub: 'user123' }, privateKey, { expiresIn: 3600 });
      const payload = verifyJWT(token, publicKey);
      expect(payload?.iat).toBeDefined();
      expect(payload?.exp).toBeDefined();
    });
  });

  describe('alg-confusion / kid corpus (SECURITY-100 C-28)', () => {
    const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const forge = (header: unknown, payload: unknown, sig: string) =>
      `${b64u(header)}.${b64u(payload)}.${sig}`;
    const hs256 = (payload: unknown, secret: string, header: Record<string, unknown> = {}) =>
      `${b64u({ alg: 'HS256', typ: 'JWT', ...header })}.${b64u(payload)}.${createHmac('sha256', secret)
        .update(`${b64u({ alg: 'HS256', typ: 'JWT', ...header })}.${b64u(payload)}`)
        .digest('base64url')}`;

    it('rejects HS256 tokens when pinned to the default asymmetric algorithms', () => {
      // Classic alg-confusion: attacker signs with the public key as the
      // HMAC secret. The alg allowlist must stop this before key use.
      const { publicKey } = generateKeyPair();
      const token = hs256({ sub: 'victim', exp: Math.floor(Date.now() / 1000) + 3600 }, publicKey);
      expect(verifyJWT(token, publicKey)).toBeNull();
    });

    it('rejects alg:none tokens', () => {
      const { publicKey } = generateKeyPair();
      const none = forge({ alg: 'none', typ: 'JWT' }, { sub: 'victim', exp: Math.floor(Date.now() / 1000) + 3600 }, '');
      expect(verifyJWT(none, publicKey)).toBeNull();
    });

    it('rejects tokens whose alg is not in the configured allowlist', () => {
      const { publicKey, privateKey } = generateKeyPair();
      const token = signJWT({ sub: 'u' }, privateKey); // RS256
      expect(verifyJWT(token, publicKey, { algorithms: ['ES256'] })).toBeNull();
    });

    it('kid path-traversal values never resolve a key', () => {
      const jwks = new JWKSManager();
      const kp = generateKeyPair();
      jwks.addKey(kp, true);
      for (const kid of ['../../dev/null', '../../etc/passwd', '..\\..\\win.ini', '%2e%2e%2f', '/etc/passwd', '']) {
        const token = signJWT({ sub: 'victim' }, kp.privateKey, { keyid: kid });
        expect(jwks.verify(token)).toBeNull();
      }
    });

    it('a valid kid pointing at the wrong key cannot launder a signature', () => {
      // Token signed by A but claiming kid=B must fail: B's public key can't
      // verify A's signature — kid is a lookup hint, never an auth bypass.
      const jwks = new JWKSManager();
      const a = generateKeyPair('key-a');
      const b = generateKeyPair('key-b');
      jwks.addKey(a);
      jwks.addKey(b, true);
      const token = signJWT({ sub: 'victim' }, a.privateKey, { keyid: 'key-b' });
      expect(jwks.verify(token)).toBeNull();
    });

    it('ES256-pinned verify rejects RS256-signed tokens and vice versa', () => {
      const ec = generateECKeyPair();
      const rsa = generateKeyPair();
      const ecToken = signJWT({ sub: 'u' }, ec.privateKey, { algorithm: 'ES256' });
      const rsaToken = signJWT({ sub: 'u' }, rsa.privateKey, { algorithm: 'RS256' });
      expect(verifyJWT(ecToken, ec.publicKey)).not.toBeNull();
      expect(verifyJWT(ecToken, ec.publicKey, { algorithms: ['ES256'] })).not.toBeNull();
      expect(verifyJWT(ecToken, rsa.publicKey)).toBeNull();
      expect(verifyJWT(rsaToken, ec.publicKey, { algorithms: ['ES256'] })).toBeNull();
    });

    it('JWKSManager.sign derives the algorithm from the key and refuses a mismatch (PJK-10)', () => {
      const jwks = new JWKSManager();
      jwks.addKey(generateECKeyPair('ec-1'), true);
      const token = jwks.sign({ sub: 'u' });
      expect(decodeJWT(token)?.header.alg).toBe('ES256');
      expect(jwks.verify(token, { algorithms: ['ES256'] })).not.toBeNull();
      expect(() => jwks.sign({ sub: 'u' }, { algorithm: 'RS256' })).toThrow(/does not match/);

      const rsa = new JWKSManager();
      rsa.addKey(generateKeyPair('rsa-1'), true);
      expect(decodeJWT(rsa.sign({ sub: 'u' }))?.header.alg).toBe('RS256');
      expect(decodeJWT(rsa.sign({ sub: 'u' }, { algorithm: 'RS512' }))?.header.alg).toBe('RS512');
      expect(() => rsa.sign({ sub: 'u' }, { algorithm: 'ES256' })).toThrow(/does not match/);
    });
  });

  describe('decodeJWT', () => {
    it('decodes a JWT without verification', () => {
      const { privateKey } = generateKeyPair();
      const token = signJWT({ sub: 'user123', custom: 'value' }, privateKey);
      const decoded = decodeJWT(token);
      expect(decoded).not.toBeNull();
      expect(decoded?.header.alg).toBe('RS256');
      expect(decoded?.payload.sub).toBe('user123');
      expect(decoded?.payload.custom).toBe('value');
    });

    it('returns null for invalid token', () => {
      expect(decodeJWT('not.a.jwt.token')).toBeNull();
      expect(decodeJWT('invalid')).toBeNull();
      expect(decodeJWT('')).toBeNull();
    });
  });
});

describe('createTokenPair: refresh/access confusion', () => {
  it('a refresh token is refused where an access token is expected', () => {
    const { publicKey, privateKey } = generateKeyPair();
    const { accessToken, refreshToken } = createTokenPair({ sub: 'u1' }, privateKey);
    // A verifier that never mentions token types gets access tokens only.
    expect(verifyJWT(accessToken, publicKey)).not.toBeNull();
    expect(verifyJWT(refreshToken, publicKey)).toBeNull();
    expect(verifyJWT(refreshToken, publicKey, { tokenType: 'access' })).toBeNull();
    // The refresh endpoint asks for one explicitly.
    expect(verifyJWT(refreshToken, publicKey, { tokenType: 'refresh' })).not.toBeNull();
    expect(verifyJWT(accessToken, publicKey, { tokenType: 'refresh' })).toBeNull();
  });

  it('access tokens are stamped typ: access', () => {
    const { privateKey } = generateKeyPair();
    const { accessToken } = createTokenPair({ sub: 'u1' }, privateKey);
    expect((decodeJWT(accessToken)?.payload as { typ?: string }).typ).toBe('access');
  });
});
