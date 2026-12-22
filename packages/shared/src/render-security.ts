/**
 * Render-time security helpers — CSP nonces and SRI integrity stamping.
 *
 * The framework controls the HTML it emits end to end, so it can stamp
 * `nonce`/`integrity` attributes on every <script> tag it generates and
 * mirror the nonce into the Content-Security-Policy header — giving a
 * strict `script-src 'self' 'nonce-…' 'strict-dynamic'` policy with zero
 * user configuration.
 *
 * Lives in pledgestack-shared so the renderer adapter can stamp its own
 * streamed output without depending on pledgestack-core.
 */

import type { RenderSecurity } from './types';

/**
 * Generates a CSP nonce (base64, 128 bits of entropy).
 * Uses globalThis.crypto so it works in Node.js and edge runtimes.
 */
export function generateCspNonce(): string {
  return randomBase64(16);
}

let randomPool: Uint8Array<ArrayBuffer> | undefined;
let randomAt = 0;

/**
 * `size` (at most 64) random bytes as base64. Asking the system for a few
 * bytes costs about as much as for 4096, so one call serves many requests.
 * Every byte is used once, then erased.
 */
export function randomBase64(size: number): string {
  if (!Number.isInteger(size) || size < 1 || size > 64) throw new RangeError('randomBase64: size must be 1 to 64');
  if (!randomPool || randomAt + size > randomPool.length) {
    randomPool ??= new Uint8Array(4096);
    crypto.getRandomValues(randomPool);
    randomAt = 0;
  }
  const bytes = randomPool.subarray(randomAt, randomAt + size);
  randomAt += size;
  const text = btoa(String.fromCharCode(...bytes));
  bytes.fill(0);
  return text;
}

/**
 * Attribute fragment for a framework-emitted <script> tag.
 * `src` is the tag's src URL, used to look up an SRI hash.
 */
export function scriptSecurityAttrs(security: RenderSecurity | undefined, src?: string): string {
  if (!security) return '';
  let attrs = '';
  if (security.cspNonce) attrs += ` nonce="${security.cspNonce}"`;
  const integrity = src ? security.assetIntegrity?.[src] : undefined;
  if (integrity) attrs += ` integrity="${integrity}"`;
  return attrs;
}

/**
 * <script> `type` values that execute (or are otherwise governed by
 * script-src) and therefore need the CSP nonce. Everything else —
 * application/json, application/ld+json, text/plain, … — is an inert data
 * block; stamping a nonce on those would be harmless but pointless, and
 * skipping them avoids touching raw JSON payloads.
 */
const EXECUTABLE_SCRIPT_TYPES = new Set([
  'module',
  'importmap',
  'speculationrules',
  'text/javascript',
  'application/javascript',
  'text/ecmascript',
  'application/ecmascript',
]);

/**
 * Parses a tag's attribute string the way a browser tokenizes it, so a
 * `src=` or `type=` *inside another attribute's value*
 * (`data-x='src="/__pledge__/a"'`) is never mistaken for the attribute.
 * Returns lower-cased names mapped to every value they were given (a
 * duplicate attribute is visible to callers; browsers use the first).
 */
function parseAttributes(attrs: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const re = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrs)) !== null) {
    const name = m[1]!.toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    const list = out.get(name);
    if (list) list.push(value);
    else out.set(name, [value]);
  }
  return out;
}

/** The single value of attribute `name`, or undefined when absent or repeated. */
function singleAttr(parsed: Map<string, string[]>, name: string): string | undefined {
  const values = parsed.get(name);
  return values && values.length === 1 ? values[0] : undefined;
}

/**
 * A framework asset path: `/__pledge__/` followed by plain path segments,
 * with no `.`/`..` segment, backslash or percent-encoding that could make
 * the browser resolve it somewhere else (`/__pledge__/../uploads/x.js`).
 */
function isFrameworkAssetSrc(src: string): boolean {
  if (!src.startsWith('/__pledge__/')) return false;
  const path = src.split(/[?#]/, 1)[0]!;
  if (/[\\%\s]/.test(src) || [...src].some((c) => c.charCodeAt(0) < 0x20)) return false;
  return path
    .slice('/__pledge__/'.length)
    .split('/')
    .every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

function isExecutableScript(attrs: string): boolean {
  const parsed = parseAttributes(attrs);
  if ((parsed.get('type')?.length ?? 0) > 1) return true; // ambiguous: treat as executable (never stamped unless framework)
  const type = parsed.get('type')?.[0];
  // No type attribute → classic script → executable.
  if (type === undefined) return true;
  return EXECUTABLE_SCRIPT_TYPES.has(type.toLowerCase().trim());
}

/**
 * Framework bootstrap assignments (`window.__PLEDGE_ROUTE__={...}`,
 * `window.__PLEDGE_ENV__ = {...};`) that renderers emit without threading the
 * security context. Recognised only when the right-hand side parses as pure
 * JSON, so an attacker-injected `<script>window.__PLEDGE_ROUTE__=1;alert(1)`
 * can never borrow the framework's nonce.
 */
const FRAMEWORK_DATA_ASSIGN = /^\s*window\.__PLEDGE_(?:ROUTE|ENV|DEHYDRATED)__\s*=\s*([\s\S]*?);?\s*$/;

function isFrameworkInlineData(body: string): boolean {
  const m = FRAMEWORK_DATA_ASSIGN.exec(body);
  if (!m) return false;
  try {
    JSON.parse(m[1]!);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when the script is emitted by the framework itself and may therefore
 * carry the per-request nonce: a same-origin framework asset
 * (`/__pledge__/…` or a src the build registered in `assetIntegrity`), or a
 * framework JSON-assignment bootstrap. User-authored, plugin-injected and
 * attacker-injected scripts are deliberately NOT stamped — a blanket nonce
 * would turn a markup-injection bug into full CSP bypass.
 */
function isFrameworkScript(attrs: string, body: string | undefined, security: RenderSecurity): boolean {
  const parsed = parseAttributes(attrs);
  if (parsed.has('src')) {
    const src = singleAttr(parsed, 'src');
    if (src === undefined) return false; // repeated src: never trusted
    return (
      isFrameworkAssetSrc(src) ||
      (security.assetIntegrity !== undefined && Object.prototype.hasOwnProperty.call(security.assetIntegrity, src))
    );
  }
  return body !== undefined && isFrameworkInlineData(body);
}

/**
 * Stamps nonce/bintegrityson the framework-emitted executable <script> tags of
 * a rendered HTML document, and integrity on framework assets.
 *
 * Only framework scripts get the nonce (see isFrameworkScript). Scripts the
 * framework emits from its own emit sites already carry `nonce` via
 * scriptSecurityAttrs and are left as-is. Data blocks (application/json,
 * application/ld+json, …) are left alone — they don't execute and their raw
 * text must not be modified.
 *
 * Note on data-block contents: a `<script` substring inside a JSON string
 * value still gets matched here (JSON.stringify doesn't escape `<`), which
 * would corrupt the payload. Framework emit sites escape `<` via
 * escapeJsonForScript, preventing both that corruption and `</script>`
 * breakout.
 */
export function applyScriptSecurity(html: string, security: RenderSecurity | undefined): string {
  if (!security?.cspNonce && !security?.assetIntegrity && !security?.strict) return html;
  return html
    .replace(/<script\b([^>]*)>/gi, (match, attrs: string, offset: number) => {
      let extra = '';
      if (isExecutableScript(attrs)) {
        const rest = html.slice(offset + match.length);
        const end = rest.search(/<\/script/i);
        const body = end === -1 ? undefined : rest.slice(0, end);
        if (isFrameworkScript(attrs, body, security)) {
          if (security.cspNonce && !/\bnonce\s*=/i.test(attrs)) {
            extra += ` nonce="${security.cspNonce}"`;
          }
          const src = singleAttr(parseAttributes(attrs), 'src');
          const integrity =
            src !== undefined && security.assetIntegrity && Object.prototype.hasOwnProperty.call(security.assetIntegrity, src)
              ? security.assetIntegrity[src]
              : undefined;
          if (integrity && !/\bintegrity\s*=/i.test(attrs)) {
            extra += ` integrity="${integrity}"`;
          }
        } else if (
          security.strict &&
          !/\bsrc\s*=/i.test(attrs) &&
          !/\bnonce\s*=/i.test(attrs)
        ) {
          // Strict mode fails closed: an inline executable script we can't
          // prove framework-owned would run without a nonce — exactly what
          // the strict CSP forbids. Emitting it silently would either ship a
          // broken bootstrap or launder an injection.
          throw new Error(
            'applyScriptSecurity: security "strict" refuses to emit an inline executable <script> ' +
            'that is not a recognized framework bootstrap — it would carry no CSP nonce. ' +
            'Move the script to an external file or emit a pure-JSON window.__PLEDGE_* assignment.',
          );
        }
      }
      return extra ? `<script${extra}${attrs}>` : match;
    })
    // <link> subresources (framework-emitted stylesheets like
    // /__pledge__/client.css) get integrity="sha384-…" too.
    .replace(/<link\b([^>]*)>/gi, (match, attrs: string) => {
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
      const integrity = href ? security.assetIntegrity?.[href] : undefined;
      if (!integrity || /\bintegrity\s*=/i.test(attrs)) return match;
      return `<link integrity="${integrity}"${attrs}>`;
    });
}

/**
 * Escapes a JSON payload for safe embedding inside an inline <script>
 * block: `<` → `<` prevents `</script>` breakout and stops
 * applyScriptSecurity from matching tag-like substrings inside the data.
 */
export function escapeJsonForScript(json: string): string {
  return json.replace(/</g, '\\u003c');
}

/**
 * Serializes a string into a JS string literal safe to embed inside an
 * inline <script> body — `JSON.stringify` output with `<` rewritten as
 * `<`, so the literal can never contain `</script` or open `<!--`.
 * This is the embed pattern for flight/RSC payloads delivered via inline
 * scripts (`(self.__pledge_rsc_chunks__||=[]).push(<literal>)`).
 */
export function scriptSafeStringLiteral(value: string): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/**
 * Extracts the exact byte content of every executable inline <script> body
 * in an HTML document. External scripts (`src=`) and inert data blocks
 * (application/json, …) are excluded — they're governed by 'self' or don't
 * execute at all.
 */
export function extractInlineScriptBodies(html: string): string[] {
  const bodies: string[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1]!;
    const body = m[2]!;
    if (/\bsrc\s*=/i.test(attrs)) continue;
    if (!isExecutableScript(attrs)) continue;
    if (body.trim() === '') continue;
    bodies.push(body);
  }
  return bodies;
}

/**
 * CSP `script-src` hash sources (`'sha256-…'`) for every inline script in
 * the document — the alternative to nonces for HTML that is shared across
 * requests (ISR cache, prerendered pages): the bytes are frozen, so the
 * hashes stay valid. Uses WebCrypto, so it works in Node 20+ and edge
 * runtimes.
 */
export async function inlineScriptHashes(html: string): Promise<string[]> {
  const bodies = extractInlineScriptBodies(html);
  const hashes: string[] = [];
  const encoder = new TextEncoder();
  for (const body of bodies) {
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(body));
    let binary = '';
    for (const b of new Uint8Array(digest)) binary += String.fromCharCode(b);
    hashes.push(`'sha256-${btoa(binary)}'`);
  }
  return hashes;
}

/**
 * Finds cross-origin <script src>/<link href> references in emitted HTML
 * that carry no `integrity` attribute. Third-party subresources without
 * SRI execute with full page privilege if the CDN is compromised — the
 * build surfaces these as warnings so developers can add integrity (or
 * self-host).
 */
export function findExternalAssetsWithoutIntegrity(html: string): string[] {
  const flagged: string[] = [];
  const scan = (tagRe: RegExp, attrRe: RegExp) => {
    for (const match of html.matchAll(tagRe)) {
      const attrs = match[1]!;
      const url = attrRe.exec(attrs)?.[1];
      if (!url || !/^https?:\/\//i.test(url)) continue;
      if (/\bintegrity\s*=/i.test(attrs)) continue;
      flagged.push(url);
    }
  };
  scan(/<script\b([^>]*)>/gi, /\bsrc\s*=\s*["']([^"']+)["']/i);
  scan(/<link\b([^>]*)>/gi, /\bhref\s*=\s*["']([^"']+)["']/i);
  return flagged;
}
