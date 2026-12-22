import { afterEach, describe, expect, it, vi } from 'vitest';
import { cachedFetchWithCookies, clearCookieVariantCache, revalidateTag } from './fetch-cache';

afterEach(() => {
  vi.restoreAllMocks();
  clearCookieVariantCache();
});

function mockFetch() {
  let calls = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    calls++;
    return new Response(JSON.stringify({ n: calls }), { headers: { 'content-type': 'application/json' } });
  });
  return () => calls;
}

const get = (session: string, tags: string[] = []) => cachedFetchWithCookies('https://api.example/me', {
  cookies: { session }, variantCookies: ['session'], next: { revalidate: 60, tags },
});

describe('cookie-variant cache (PJR-16)', () => {
  it('revalidateTag drops tagged cookie-variant entries', async () => {
    const calls = mockFetch();
    await get('a', ['me']);
    await get('a', ['me']);
    expect(calls()).toBe(1);
    revalidateTag('me');
    await get('a', ['me']);
    expect(calls()).toBe(2);
  });

  it('is capped: the least recently used variant is evicted', async () => {
    const calls = mockFetch();
    await get('first');
    for (let i = 0; i < 10_000; i++) await get(`s${i}`);
    expect(calls()).toBe(10_001);
    await get('first');
    expect(calls()).toBe(10_002);
  });
});
