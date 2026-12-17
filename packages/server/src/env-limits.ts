/**
 * Numeric limits read from the environment (`PLEDGE_MAX_BODY_SIZE`,
 * `PLEDGE_REQUEST_TIMEOUT`). A malformed value must never weaken a limit:
 * `parseInt('1mb')` is `NaN`, and `size > NaN` is always false, so a typo used
 * to remove the body-size cap entirely. Anything but a plain positive integer
 * falls back to the safe default, with a warning naming the variable.
 */
const warned = new Set<string>();

export function envLimit(name: string, fallback: number, env: Record<string, string | undefined> = process.env): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = /^\s*\d+\s*$/.test(raw) ? Number(raw) : NaN;
  if (Number.isSafeInteger(value) && value > 0) return value;
  if (!warned.has(name)) {
    warned.add(name);
    console.warn(`[pledgestack] ${name}=${JSON.stringify(raw)} is not a positive whole number; using the default ${fallback}.`);
  }
  return fallback;
}

/** Request body cap in bytes (default 1 MiB). */
export function maxBodySize(env?: Record<string, string | undefined>): number {
  return envLimit('PLEDGE_MAX_BODY_SIZE', 1_048_576, env);
}

/** Request timeout in milliseconds (default 30 s). */
export function requestTimeoutMs(env?: Record<string, string | undefined>): number {
  return envLimit('PLEDGE_REQUEST_TIMEOUT', 30_000, env);
}
