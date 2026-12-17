import { describe, it, expect } from 'vitest';
import { compressResponse } from 'pledgestack-core';

describe('Compression (#47)', () => {
  it('compresses with gzip when accepted', () => {
    const body = 'a'.repeat(1000);
    const { body: compressed, encoding } = compressResponse(body, 'gzip');
    expect(encoding).toBe('gzip');
    expect(compressed.length).toBeLessThan(Buffer.byteLength(body));
  });

  it('compresses with deflate when accepted', () => {
    const body = 'a'.repeat(1000);
    const { body: compressed, encoding } = compressResponse(body, 'deflate');
    expect(encoding).toBe('deflate');
    expect(compressed.length).toBeLessThan(Buffer.byteLength(body));
  });

  it('returns no encoding when none accepted', () => {
    const body = 'test body';
    const { encoding } = compressResponse(body, '');
    expect(encoding).toBeNull();
  });

  it('prefers gzip over deflate', () => {
    const body = 'a'.repeat(1000);
    const { encoding } = compressResponse(body, 'deflate, gzip');
    expect(encoding).toBe('gzip');
  });

  it('returns null encoding for unsupported encodings', () => {
    const body = 'test body';
    const { encoding } = compressResponse(body, 'br');
    expect(encoding).toBeNull();
  });

  it('handles empty accept-encoding', () => {
    const body = 'test';
    const { body: result, encoding } = compressResponse(body, '');
    expect(encoding).toBeNull();
    expect(Buffer.isBuffer(result)).toBe(true);
  });
});

describe('BREACH-safe compression policy', async () => {
  const { mayCompress } = await import('./compression-policy');
  const { maskCsrfToken, unmaskCsrfToken } = await import('pledgestack-shared');
  const { validateCsrfToken } = await import('pledgestack-auth');
  const session = ['__Host-pledge_session=abc; HttpOnly; Secure'];

  it('compresses requests the site itself started, even when they set credentials', () => {
    expect(mayCompress({ 'sec-fetch-site': 'same-origin', cookie: 'a=1' }, session)).toBe(true);
    expect(mayCompress({ 'sec-fetch-site': 'none', cookie: 'a=1' }, session)).toBe(true);
  });

  it('compresses cookie-less requests and framework marker cookies', () => {
    expect(mayCompress({ 'sec-fetch-site': 'cross-site' }, session)).toBe(true);
    expect(mayCompress({ 'sec-fetch-site': 'cross-site', cookie: 'a=1' }, ['__Host-pledge_at=v2.1.x; HttpOnly', 'pledge_ct=x'])).toBe(true);
    expect(mayCompress({ cookie: 'a=1' }, undefined)).toBe(true);
  });

  it('keeps a cross-site, cookie-bearing response that sets a credential uncompressed', () => {
    expect(mayCompress({ 'sec-fetch-site': 'cross-site', cookie: 'a=1' }, session)).toBe(false);
    expect(mayCompress({ 'sec-fetch-site': 'same-site', cookie: 'a=1' }, session)).toBe(false);
    expect(mayCompress({ cookie: 'a=1' }, session)).toBe(false);
  });

  it('masked CSRF tokens differ on every render and still validate', () => {
    const token = 'f'.repeat(64);
    const a = maskCsrfToken(token);
    const b = maskCsrfToken(token);
    expect(a).not.toBe(b);
    expect(a).not.toContain(token);
    expect(unmaskCsrfToken(a)).toBe(token);
    expect(validateCsrfToken(token, a)).toBe(true);
    expect(validateCsrfToken(token, b)).toBe(true);
    expect(validateCsrfToken(token, token)).toBe(true);
    expect(validateCsrfToken('e'.repeat(64), a)).toBe(false);
    expect(validateCsrfToken(token, 'm1.zz.zz')).toBe(false);
    expect(validateCsrfToken(token, 'm1.00.')).toBe(false);
  });
});

describe('hand-written CSRF fields in React pages', async () => {
  const { maskCsrfFields } = await import('./handler');
  const { unmaskCsrfToken } = await import('pledgestack-shared');
  it('masks plain _csrf values in either attribute order, and leaves masked values and other inputs alone', () => {
    const t = 'a'.repeat(64);
    const out = maskCsrfFields(`<form><input type="hidden" name="_csrf" value="${t}"><input value="${t}" name='_csrf'/><input name="q" value="${t}"></form>`);
    const values = [...out.matchAll(/value=["']([^"']+)["']/g)].map((m) => m[1]);
    expect(values[0]).toMatch(/^m1\./);
    expect(values[1]).toMatch(/^m1\./);
    expect(unmaskCsrfToken(values[0])).toBe(t);
    expect(values[2]).toBe(t);
    expect(maskCsrfFields(out)).toBe(out);
  });
});
