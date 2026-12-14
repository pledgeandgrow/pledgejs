/**
 * Rate limiter — token bucket algorithm, per process.
 *
 * State lives in a JS Map in this process. In a clustered / multi-worker
 * deployment each worker enforces its own bucket, so the effective limit is
 * `maxTokens × workerCount`. For a hard global limit put the limiter behind
 * a shared store (e.g. Redis) or run a single process.
 */

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

interface Bucket {
  tokens: number;
  lastRefill: number;
}
const buckets = new Map<string, Bucket>();

/** Cap on tracked buckets so a unique-key flood cannot grow memory unbounded. */
const MAX_BUCKETS = 50000;

/** Evict fully-refilled (idle) buckets, then the oldest, when over the cap. */
function evictBuckets(maxTokens: number): void {
  for (const [key, bucket] of buckets) {
    if (bucket.tokens >= maxTokens) buckets.delete(key);
  }
  if (buckets.size <= MAX_BUCKETS) return;
  const overflow = buckets.size - MAX_BUCKETS;
  let removed = 0;
  for (const key of buckets.keys()) {
    if (removed >= overflow) break;
    buckets.delete(key);
    removed++;
  }
}

/**
 * Checks if a request should be allowed under the rate limit.
 *
 * @param key Identifier (IP, API key, user ID)
 * @param maxTokens Burst capacity
 * @param refillRate Tokens per second (sustained rate)
 */
export function checkRateLimit(key: string, maxTokens: number, refillRate: number): RateLimitResult {
  const now = Date.now();
  let bucket = buckets.get(key);

  if (!bucket) {
    if (buckets.size >= MAX_BUCKETS) evictBuckets(maxTokens);
    bucket = { tokens: maxTokens, lastRefill: now };
    buckets.set(key, bucket);
  }

  const elapsed = (now - bucket.lastRefill) / 1000;
  bucket.tokens = Math.min(maxTokens, bucket.tokens + elapsed * refillRate);
  bucket.lastRefill = now;

  if (bucket.tokens >= 1.0) {
    bucket.tokens -= 1.0;
    return { allowed: true, remaining: bucket.tokens, retryAfterMs: 0 };
  }

  const retrySecs = (1.0 - bucket.tokens) / refillRate;
  return { allowed: false, remaining: 0, retryAfterMs: Math.ceil(retrySecs * 1000) };
}

/** Resets the rate limit for a given key. */
export function resetRateLimit(key: string): void {
  buckets.delete(key);
}

/** Clears all rate limit buckets. */
export function clearAllRateLimits(): void {
  buckets.clear();
}
