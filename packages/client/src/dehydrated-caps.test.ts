import { describe, it, expect } from 'vitest';
import { hydrateCache } from './advanced-hooks';
import { responseCache } from './data-hooks';

/**
 * SECURITY-100 F-51: dehydrated-state parse caps. The payload embedded in
 * HTML crosses a trust boundary — hydrateCache must bound its size, reject
 * non-object shapes, and skip prototype-polluting keys.
 */
describe('hydrateCache — parse caps', () => {
  it('hydrates well-formed entries', () => {
    responseCache.clear();
    hydrateCache(JSON.stringify({ '/api/x': { data: 1, timestamp: 123 } }));
    expect(responseCache.get('/api/x')?.data).toBe(1);
    responseCache.clear();
  });

  it('ignores malformed, non-object and oversized payloads', () => {
    responseCache.clear();
    hydrateCache('not json{');
    hydrateCache('[1,2,3]');
    hydrateCache('"a string"');
    hydrateCache(JSON.stringify({ '/k': { data: 'v' } }).slice(0, -1)); // truncated
    const huge = JSON.stringify({ big: 'x'.repeat(5 * 1024 * 1024) });
    hydrateCache(huge);
    expect(responseCache.size).toBe(0);
  });

  it('skips prototype-polluting and non-object entries', () => {
    responseCache.clear();
    const hostile = JSON.stringify({
      '__proto__': { data: 'polluted', timestamp: 1 },
      'constructor': { data: 'x', timestamp: 1 },
      '/ok': 'not-an-object',
      '/good': { data: 'fine', timestamp: 2 },
    });
    hydrateCache(hostile);
    expect(responseCache.has('__proto__')).toBe(false);
    expect(responseCache.has('constructor')).toBe(false);
    expect(responseCache.has('/ok')).toBe(false);
    expect(responseCache.get('/good')?.data).toBe('fine');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    responseCache.clear();
  });
});
