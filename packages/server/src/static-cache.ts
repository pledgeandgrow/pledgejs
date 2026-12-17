/**
 * Cache-Control for files served from public/.
 *
 * Only fingerprinted names (a hash segment of 8+ hex chars, e.g.
 * `app.a1b2c3d4.js` or `logo-a1b2c3d4e5.png`) are safe to cache `immutable`
 * for a year — the name changes whenever the bytes do. Unhashed files such as
 * `logo.png` or `favicon.ico` keep their URL across deploys, so they get a
 * short max-age and must revalidate (the ETag makes that a cheap 304).
 */
const FINGERPRINT = /[.-][0-9a-f]{8,}\.[^./]+$/i;

export function publicCacheControl(fileName: string): string {
  const base = fileName.replace(/^.*[\\/]/, '');
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot).toLowerCase() : '';
  if (ext === '.html' || ext === '') return 'no-cache, must-revalidate';
  if (FINGERPRINT.test(base)) return 'public, max-age=31536000, immutable';
  return 'public, max-age=3600, must-revalidate';
}
