/**
 * Escaping and validation rules of the HTML renderer. Everything the renderer
 * writes goes through one of these; see docs/design/html-renderer-and-sprouts.md
 * ("Security rules") for the list each test in escape.test.ts checks.
 */

export { escapeHtml } from 'pledgestack-shared';

/** Element names: letters, digits and hyphens, starting with a letter. */
export const TAG_NAME_RE = /^[A-Za-z][A-Za-z0-9-]*$/;

/**
 * Attribute names. The HTML spec allows almost anything, but a name made of
 * these characters can never end the tag, start a new attribute or inject a
 * value, so a spread of untrusted keys cannot break out.
 */
export const ATTR_NAME_RE = /^[A-Za-z_:][A-Za-z0-9_:.-]*$/;

/** Elements that never have children or an end tag. */
export const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr',
]);

/** Elements whose content the HTML parser does not decode (raw text). */
export const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);

/** Attributes whose value the browser treats as a URL it may navigate to or load. */
export const URL_ATTRIBUTES = new Set([
  'href', 'src', 'action', 'formaction', 'poster', 'xlink:href', 'cite', 'background', 'data', 'manifest', 'ping', 'codebase',
]);

/** Value written in place of a blocked URL (what React 19 writes too). */
export const BLOCKED_URL = 'about:blank#blocked';

// Browsers drop ASCII tab/newline anywhere in a URL scheme and leading C0
// controls/spaces before it, so `java\tscript:` and ` javascript:` both run.
// eslint-disable-next-line no-control-regex
const URL_NOISE_RE = /[\u0000- \u007f]/g;
const SAFE_DATA_URL_RE = /^data:image\/(?:png|gif|jpe?g|webp|avif|bmp|x-icon);/i;

/**
 * Returns `url` unchanged unless it uses a scheme that runs script
 * (`javascript:`, `vbscript:`) or is a `data:` URL other than a raster image
 * (`data:text/html` and `data:image/svg+xml` can run script).
 */
export function sanitizeUrl(url: string): string {
  const compact = url.replace(URL_NOISE_RE, '').toLowerCase();
  // Entities are not decoded in attribute values we write (we escape `&`),
  // so `&#106;avascript:` stays inert; only the literal scheme matters.
  if (compact.startsWith('javascript:') || compact.startsWith('vbscript:')) return BLOCKED_URL;
  if (compact.startsWith('data:') && !SAFE_DATA_URL_RE.test(compact)) return BLOCKED_URL;
  return url;
}

/**
 * Checks the text of a `<script>` or `<style>` element. Raw-text content is
 * not decoded by the parser, so it cannot be escaped; anything that could end
 * the element (or open an HTML comment, which changes how `</script>` parses)
 * is rejected instead.
 */
export function checkRawText(tag: string, text: string): string {
  const lower = text.toLowerCase();
  if (lower.includes(`</${tag}`) || lower.includes('<!--')) {
    throw new Error(`<${tag}> content must not contain "</${tag}" or "<!--" (it would end the element early). Escape it (for JSON use \\u003c) or load the code from a file.`);
  }
  return text;
}

const UNITLESS = new Set([
  'animation-iteration-count', 'aspect-ratio', 'column-count', 'columns', 'flex', 'flex-grow', 'flex-shrink', 'font-weight',
  'grid-area', 'grid-column', 'grid-column-end', 'grid-column-start', 'grid-row', 'grid-row-end', 'grid-row-start',
  'line-clamp', 'line-height', 'opacity', 'order', 'orphans', 'scale', 'tab-size', 'widows', 'z-index', 'zoom',
  'fill-opacity', 'flood-opacity', 'stop-opacity', 'stroke-opacity', 'stroke-miterlimit',
]);
const CSS_PROP_RE = /^(?:--[A-Za-z0-9_-]+|-?[a-z][a-z0-9-]*)$/;

/** `{ fontSize: 12, '--gap': '1rem' }` → `font-size:12px;--gap:1rem` (property names validated, values escaped by the caller). */
export function styleToString(style: Record<string, unknown>): string {
  const out: string[] = [];
  for (const [key, raw] of Object.entries(style)) {
    if (raw === null || raw === undefined || raw === false || raw === '') continue;
    const prop = key.startsWith('--') ? key : key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/^ms-/, '-ms-');
    if (!CSS_PROP_RE.test(prop)) throw new Error(`style: invalid CSS property name ${JSON.stringify(key)}`);
    let value: string;
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) throw new Error(`style.${key}: ${raw} is not a finite number`);
      value = raw === 0 || prop.startsWith('--') || UNITLESS.has(prop) ? String(raw) : `${raw}px`;
    } else if (typeof raw === 'string') {
      value = raw;
    } else {
      throw new Error(`style.${key}: expected a string or number, got ${typeof raw}`);
    }
    out.push(`${prop}:${value}`);
  }
  return out.join(';');
}
