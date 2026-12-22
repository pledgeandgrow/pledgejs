import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkRateLimit, clearAllRateLimits } from './rate-limiter';

afterEach(() => {
  vi.restoreAllMocks();
  clearAllRateLimits();
});

describe('rate-limit bucket eviction (PJR-17)', () => {
  it('evicts refilled idle buckets by their own capacity before a drained one', () => {
    clearAllRateLimits();
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    // A client that used up its bucket, which refills very slowly.
    expect(checkRateLimit('victim', 2, 0.001).allowed).toBe(true);
    expect(checkRateLimit('victim', 2, 0.001).allowed).toBe(true);
    expect(checkRateLimit('victim', 2, 0.001).allowed).toBe(false);
    // Fill the table with buckets that are full again one second later.
    for (let i = 0; i < 49_999; i++) checkRateLimit(`k${i}`, 5, 10);
    now += 1000;
    // A new key forces eviction: the refilled buckets go, the drained one stays.
    checkRateLimit('newcomer', 1000, 1);
    checkRateLimit('newcomer-2', 1000, 1);
    expect(checkRateLimit('victim', 2, 0.001).allowed).toBe(false);
  });
});
