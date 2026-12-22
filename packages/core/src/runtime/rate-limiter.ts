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
  /** The bucket's own capacity and refill rate (callers may use several). */
  maxTokens: number;
  refillRate: number;
}
const buckets = new Map<string, Bucket>();

/** Cap on tracked buckets so a unique-key flood cannot grow memory unbounded. */
const MAX_BUCKETS = 50000;

/**
 * Evicts idle buckets — full once refilled to now, by each bucket's own
 * capacity and rate — then the least recently refilled until there is room
 * for one more. A bucket that is still draining is evicted only last, so a
 * flood of fresh keys cannot reset a limited client.
 */
function evictBuckets(now: number): void {
  for (const [key, bucket] of buckets) {
    const refilled = bucket.tokens + ((now - bucket.lastRefill) / 1000) * bucket.refillRate;
    if (refilled >= bucket.maxTokens) buckets.delete(key);
  }
  // The map is kept in refill order (each use moves its bucket to the end),
  // so the first keys are the least recently used.
  for (const key of buckets.keys()) {
    if (buckets.size < MAX_BUCKETS) break;
    buckets.delete(key);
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
    if (buckets.size >= MAX_BUCKETS) evictBuckets(now);
    bucket = { tokens: maxTokens, lastRefill: now, maxTokens, refillRate };
    buckets.set(key, bucket);
  }
  bucket.maxTokens = maxTokens;
  bucket.refillRate = refillRate;

  const elapsed = (now - bucket.lastRefill) / 1000;
  bucket.tokens = Math.min(maxTokens, bucket.tokens + elapsed * refillRate);
  bucket.lastRefill = now;
  buckets.delete(key);
  buckets.set(key, bucket);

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
