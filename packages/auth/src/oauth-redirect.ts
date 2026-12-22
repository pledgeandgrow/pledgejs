/**
 * Validate that a redirect URL is safe (same-origin relative path or matches
 * the allowed base). Prevents open redirect via crafted OAuth state.
 */
export function isSafeRedirect(redirect: string, allowedBase?: string): boolean {
  if (typeof redirect !== 'string') return false;
  // Backslashes and control characters are normalised by browsers ("/\evil.com"
  // becomes "//evil.com"), so they must never appear in a same-origin path.
  // eslint-disable-next-line no-control-regex
  if (/[\\\x00-\x20]/.test(redirect)) return false;
  // Relative paths (starting with /) are same-origin.
  if (redirect.startsWith('/') && !redirect.startsWith('//')) return true;
  if (!allowedBase) return false;
  try {
    const redirectUrl = new URL(redirect);
    const baseUrl = new URL(allowedBase);
    return redirectUrl.origin === baseUrl.origin;
  } catch {
    return false;
  }
}
