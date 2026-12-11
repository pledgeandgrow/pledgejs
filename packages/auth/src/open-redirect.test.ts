import { describe, it, expect } from 'vitest';
import { validateRedirect, safeRedirect, toSafeRedirectUrl } from './open-redirect';
import { isSafeUrlValue } from 'pledgestack-shared';

describe('Open Redirect Protection', () => {
  describe('validateRedirect', () => {
    it('allows relative paths', () => {
      expect(validateRedirect('/dashboard')).toBe('/dashboard');
      expect(validateRedirect('/about')).toBe('/about');
    });

    it('blocks javascript: scheme', () => {
      expect(validateRedirect('javascript:alert(1)')).toBeNull();
    });

    it('blocks data: scheme', () => {
      expect(validateRedirect('data:text/html,<script>alert(1)</script>')).toBeNull();
    });

    it('blocks vbscript: scheme', () => {
      expect(validateRedirect('vbscript:msgbox(1)')).toBeNull();
    });

    it('blocks file: scheme', () => {
      expect(validateRedirect('file:///etc/passwd')).toBeNull();
    });

    it('blocks protocol-relative URLs', () => {
      expect(validateRedirect('//evil.com')).toBeNull();
    });

    it('blocks backslash protocol-relative bypass', () => {
      // Browsers normalize \ to / — /\evil.com navigates as //evil.com
      expect(validateRedirect('/\\evil.com')).toBeNull();
      expect(validateRedirect('\\evil.com')).toBeNull();
      expect(validateRedirect('/\\/\\evil.com')).toBeNull();
      expect(validateRedirect('https:\\evil.com')).toBeNull();
    });

    it('blocks control characters that URL parsing strips', () => {
      // WHATWG URL strips \t \r \n anywhere — "java\tscript:" parses as javascript:
      expect(validateRedirect('java\tscript:alert(1)')).toBeNull();
      expect(validateRedirect('/foo\nbar')).toBeNull();
      expect(validateRedirect('jav\nascript:alert(1)')).toBeNull();
    });

    it('blocks path traversal in redirects', () => {
      expect(validateRedirect('/../etc/passwd')).toBeNull();
    });

    it('blocks external URLs without allowlist', () => {
      expect(validateRedirect('https://evil.com')).toBeNull();
    });

    it('allows external URLs in allowlist', () => {
      expect(validateRedirect('https://trusted.com', { allowedHosts: ['trusted.com'] })).toBe('https://trusted.com');
    });

    it('allows same-origin absolute URLs', () => {
      expect(validateRedirect('https://example.com/page', {
        allowSameOrigin: true,
        origin: 'https://example.com',
      })).toBe('https://example.com/page');
    });

    it('blocks empty input', () => {
      expect(validateRedirect('')).toBeNull();
    });

    it('blocks non-string input', () => {
      expect(validateRedirect(null as any)).toBeNull();
    });
  });

  describe('safeRedirect', () => {
    it('returns a Response with redirect when valid', () => {
      const response = safeRedirect('/dashboard');
      expect(response.status).toBe(307);
      expect(response.headers.get('Location')).toBe('/dashboard');
    });

    it('returns 400 when URL is dangerous', () => {
      const response = safeRedirect('javascript:alert(1)');
      expect(response.status).toBe(400);
    });

    it('returns 400 when URL is null', () => {
      const response = safeRedirect(null as any);
      expect(response.status).toBe(400);
    });

    it('supports custom status code', () => {
      const response = safeRedirect('/dashboard', 302);
      expect(response.status).toBe(302);
    });
  });
});

describe('toSafeRedirectUrl (ROADMAP goal 35)', () => {
  it('mints a SafeUrl only for validated targets', () => {
    const ok = toSafeRedirectUrl('/account');
    expect(ok && isSafeUrlValue(ok) ? ok.href : null).toBe('/account');
    expect(toSafeRedirectUrl('https://evil.com/')).toBeNull();
    expect(toSafeRedirectUrl('javascript:alert(1)')).toBeNull();
    expect(toSafeRedirectUrl('//allowed.com/x', { allowedHosts: ['allowed.com'] })).toBeNull();
  });
});
