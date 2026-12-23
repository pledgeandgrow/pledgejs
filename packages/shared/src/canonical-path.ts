/** One spelling for every address, so that all rules judge the same path. */

/** Kept encoded: decoded, they would end or split a segment, or (line breaks) escape the `.` of a pattern. */
// eslint-disable-next-line no-control-regex -- control characters stay encoded
const ENCODED = /[%/\\?#\x00-\x1f\x7f\u2028\u2029]/g;

function decode(segment: string): string {
  // A "%" that starts no escape stands for itself.
  const text = segment.replace(/%(?![0-9A-Fa-f]{2})/g, '%25');
  try {
    return decodeURIComponent(text).replace(ENCODED, encodeURIComponent);
  } catch {
    return segment; // bytes that are no UTF-8
  }
}

/**
 * `path` with every segment decoded once: `/%C3%BCber`, `/%c3%bcber` and
 * `/über` are one address, for the router and for whatever protects, limits,
 * redirects or exempts it. `%2F` stays encoded (it does not start a segment),
 * and so does `%25`: `/%2561` is not `/a`. Applying it twice changes nothing.
 */
export function canonicalPath(path: string): string {
  return path.includes('%') ? path.split('/').map(decode).join('/') : path;
}

/**
 * What a guard judges: the canonical path with repeated slashes as one, because
 * a catch-all page also answers `/admin//x`. For rules that protect, not for
 * rules that exempt.
 */
export function guardedPath(path: string): string {
  return canonicalPath(path).replace(/\/{2,}/g, '/');
}

/** The canonical path as a URL spells it (`/%C3%BCber`). */
export function encodedPath(path: string): string {
  return canonicalPath(path).replace(/[^\x21-\x7e]+/gu, (run) => {
    try {
      return encodeURIComponent(run);
    } catch {
      return run;
    }
  });
}
