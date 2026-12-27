import { describe, expect, it } from 'vitest';
import { requestOrigin, requestUrl } from './request-origin';

describe('request origin (SECURITY-100 #35: never from the request)', () => {
  it('is the operator\'s siteUrl when set', () => {
    expect(requestOrigin({ scheme: 'http', siteUrl: 'https://shop.example.com/base', bindHostname: '0.0.0.0', port: 3000 })).toBe('https://shop.example.com');
  });

  it('is the bind address otherwise, as before', () => {
    expect(requestOrigin({ scheme: 'http', bindHostname: 'localhost', port: 3000 })).toBe('http://localhost:3000');
    expect(requestOrigin({ scheme: 'https', siteUrl: 'not a url', bindHostname: 'localhost', port: 8443 })).toBe('https://localhost:8443');
  });

  it('an absolute-form or // request target cannot replace the origin', () => {
    expect(requestUrl('http://evil.test/x?y=1', 'https://example.com').href).toBe('https://example.com/x?y=1');
    expect(requestUrl('//evil.test/x', 'https://example.com').host).toBe('example.com');
    expect(requestUrl('/a?b=c', 'https://example.com').href).toBe('https://example.com/a?b=c');
    expect(requestUrl(undefined, 'https://example.com').href).toBe('https://example.com/');
  });
});

describe('requestOrigin: IPv6 bind host', () => {
  it('brackets an IPv6 literal so the origin is a valid URL', () => {
    const o = requestOrigin({ scheme: 'http', bindHostname: '::', port: 3000 });
    expect(o).toBe('http://[::]:3000');
    expect(requestUrl('/x', o).pathname).toBe('/x');
    expect(requestOrigin({ scheme: 'http', bindHostname: '[::1]', port: 3000 })).toBe('http://[::1]:3000');
  });
});
