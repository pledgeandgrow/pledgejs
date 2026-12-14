import { describe, it, expect } from 'vitest';
import { safeUrl, trySafeUrl, toLocation, unsafeUrl, isSafeUrlValue, UnsafeUrlError } from './safe-url';

const base = 'https://app.example.com/some/page';

/** ROADMAP goal 35 — SafeUrl for redirects and links. */
describe('safeUrl', () => {
  it('accepts same-origin relative paths and returns a path', () => {
    expect(safeUrl('/dashboard?x=1#h', { base }).href).toBe('/dashboard?x=1#h');
    expect(safeUrl('orders', { base }).href).toBe('/some/orders');
    expect(isSafeUrlValue(safeUrl('/a', { base }))).toBe(true);
  });

  it('accepts same-origin absolute and allow-listed origins', () => {
    expect(safeUrl('https://app.example.com/x', { base }).href).toBe('https://app.example.com/x');
    expect(safeUrl('https://id.example.org/login', { base, allowedOrigins: ['https://id.example.org'] }).href)
      .toBe('https://id.example.org/login');
  });

  it.each([
    ['javascript:alert(1)'],
    ['JaVaScRiPt:alert(1)'],
    ['java\tscript:alert(1)'],
    ['data:text/html,<script>alert(1)</script>'],
    ['vbscript:x'],
    ['//evil.com/path'],
    ['/\\evil.com'],
    ['\\\\evil.com'],
    ['https://evil.com/'],
    ['http://app.example.com/'], // other scheme = other origin
    ['https://user:pw@app.example.com/'],
    [' /leading-space'],
    ['ftp://app.example.com/'],
    [''],
  ])('rejects %j', (input) => {
    expect(() => safeUrl(input, { base })).toThrow(UnsafeUrlError);
    expect(trySafeUrl(input, { base })).toBeNull();
  });

  it('toLocation accepts SafeUrl and same-origin paths only', () => {
    expect(toLocation(safeUrl('/a', { base }))).toBe('/a');
    expect(toLocation('/b')).toBe('/b');
    expect(() => toLocation('//evil.com' as `/${string}`)).toThrow(UnsafeUrlError);
    expect(() => toLocation('https://evil.com' as `/${string}`)).toThrow(UnsafeUrlError);
    expect(() => toLocation('/\\evil.com' as `/${string}`)).toThrow(UnsafeUrlError);
  });

  it('unsafeUrl needs a justification and still refuses script schemes', () => {
    expect(unsafeUrl('https://partner.example/', 'partner SSO, fixed URL').href).toBe('https://partner.example/');
    expect(() => unsafeUrl('https://x/', '')).toThrow(/justification/);
    expect(() => unsafeUrl('javascript:alert(1)', 'nope')).toThrow(UnsafeUrlError);
  });
});
