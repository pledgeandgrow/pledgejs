import { describe, it, expect } from 'vitest';
import { stripInternalRequestHeaders, stripInternalResponseHeaders } from './handler';

describe('stripInternalRequestHeaders (PJ-31)', () => {
  it('removes x-pledge-* and x-middleware-* headers case-insensitively', () => {
    const headers: Record<string, string | string[] | undefined> = {
      'x-pledge-internal': 'yes',
      'X-Pledge-Auth': '1',
      'x-middleware-subrequest': 'middleware:middleware',
      'X-MIDDLEWARE-BYPASS': 'x',
      host: 'localhost',
      'x-request-id': 'abc',
      'x-forwarded-for': '1.2.3.4',
    };
    stripInternalRequestHeaders(headers);
    expect(headers['x-pledge-internal']).toBeUndefined();
    expect(headers['X-Pledge-Auth']).toBeUndefined();
    expect(headers['x-middleware-subrequest']).toBeUndefined();
    expect(headers['X-MIDDLEWARE-BYPASS']).toBeUndefined();
    // Non-internal headers untouched.
    expect(headers.host).toBe('localhost');
    expect(headers['x-request-id']).toBe('abc');
    expect(headers['x-forwarded-for']).toBe('1.2.3.4');
  });

  it('keeps x-pledge-action-id — the legitimate client→server contract', () => {
    const headers = { 'x-pledge-action-id': 'act_123', 'x-pledge-evil': 'x' };
    stripInternalRequestHeaders(headers);
    expect(headers['x-pledge-action-id']).toBe('act_123');
    expect(headers['x-pledge-evil']).toBeUndefined();
  });
});

describe('stripInternalResponseHeaders (PJ-31)', () => {
  it('removes x-pledge-* markers from outbound headers', () => {
    const out = stripInternalResponseHeaders({
      'content-type': 'image/png',
      'x-pledge-og': 'true',
      'X-Pledge-OG-Rendered': 'true',
      'x-pledge-og-error': 'true',
      'x-pledgecache-thing': 'keep', // NOT in the x-pledge- namespace — different prefix
    });
    expect(out['x-pledge-og']).toBeUndefined();
    expect(out['X-Pledge-OG-Rendered']).toBeUndefined();
    expect(out['x-pledge-og-error']).toBeUndefined();
    expect(out['content-type']).toBe('image/png');
    expect(out['x-pledgecache-thing']).toBe('keep');
  });

  it('returns the same object when nothing to strip', () => {
    const headers = { 'content-type': 'text/html' };
    expect(stripInternalResponseHeaders(headers)).toBe(headers);
  });
});
