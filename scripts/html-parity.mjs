/**
 * Dev/prod HTML parity (ROADMAP-2 goal 116). `pledge dev` and `pledge
 * start` must render the same page; only how scripts and styles are loaded
 * differs (dev: HMR client, overlay, unbundled modules; start: hashed chunks
 * with SRI). `normalizeForParity` drops exactly those parts and the
 * per-request values (nonces, CSRF tokens), so what is left must match.
 */

/** Tags whose presence or attributes differ by design between dev and start. */
const LOADER_TAGS = /<script\b[^>]*>[\s\S]*?<\/script>|<link\b[^>]*\brel=["']?(?:modulepreload|preload|stylesheet|prefetch|icon)["']?[^>]*>|<style\b[^>]*>[\s\S]*?<\/style>/gi;

export function normalizeForParity(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(LOADER_TAGS, '')
    // Per-request values.
    .replace(/\s(?:nonce|integrity|crossorigin)(?:=("[^"]*"|'[^']*'|[^\s>]+))?/gi, '')
    .replace(/(<input\b[^>]*\bname="(?:_csrf|__pledge_csrf|__pledge_submission)"[^>]*\bvalue=")[^"]*"/gi, '$1"')
    .replace(/(<meta\b[^>]*\bname="csrf-token"[^>]*\bcontent=")[^"]*"/gi, '$1"')
    // React's dev and prod builds agree on markup; whitespace between tags is not content.
    .replace(/>\s+</g, '><')
    .trim();
}

/** First difference between two normalized documents, with context; null when equal. */
export function parityDiff(a, b, context = 60) {
  if (a === b) return null;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return { at: i, dev: a.slice(Math.max(0, i - context), i + context), start: b.slice(Math.max(0, i - context), i + context) };
}
