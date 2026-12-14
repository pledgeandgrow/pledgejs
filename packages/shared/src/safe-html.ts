/**
 * `SafeHtml` — a typed HTML sink value (ROADMAP goal 34, VISION "typed
 * strings").
 *
 * HTML sinks in the framework (`PledgeResponse.html()`, `pledgestack-api`'s
 * `html()`) accept only `SafeHtml`, never a plain `string`. The only ways to
 * mint one are:
 *
 * - the `html` tagged template, which HTML-escapes every interpolation that
 *   is not itself `SafeHtml`; and
 * - `unsafeHtml(markup, justification)`, the audited escape hatch that
 *   `pledge audit` lists (it wants a `// SAFETY:` comment next to it).
 *
 * Passing a raw string to an HTML sink is therefore a compile-time error, and
 * — for JavaScript callers — a runtime `TypeError`.
 *
 * Interpolations are escaped for HTML text and quoted attribute values. They
 * are NOT made safe for unquoted attributes, `<script>`/`<style>` bodies or
 * URL attributes (`href="${url}"` with a `javascript:` URL) — use `SafeUrl`
 * for URLs and keep data out of script bodies (pass it as JSON via
 * `escapeJsonForScript`).
 */

import { escapeHtml } from './escape';

const SAFE_HTML: unique symbol = Symbol.for('pledgestack.SafeHtml');

/** HTML markup that is safe to send to an HTML sink. Mint with `html\`\`` or `unsafeHtml`. */
export interface SafeHtml {
  readonly [SAFE_HTML]: true;
  /** The markup. */
  readonly value: string;
  toString(): string;
}

/** Values the `html` template accepts as interpolations. */
export type HtmlInterpolation =
  | SafeHtml
  | string
  | number
  | bigint
  | boolean
  | null
  | undefined
  | ReadonlyArray<HtmlInterpolation>;

function mint(value: string): SafeHtml {
  return Object.freeze({
    [SAFE_HTML]: true as const,
    value,
    toString(): string {
      return value;
    },
  });
}

/** True when `value` was minted by `html\`\`` or `unsafeHtml`. */
export function isSafeHtml(value: unknown): value is SafeHtml {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[SAFE_HTML] === true &&
    typeof (value as { value?: unknown }).value === 'string'
  );
}

function renderInterpolation(value: HtmlInterpolation): string {
  if (value === null || value === undefined || value === false) return '';
  if (isSafeHtml(value)) return value.value;
  if (Array.isArray(value)) return value.map((v) => renderInterpolation(v as HtmlInterpolation)).join('');
  return escapeHtml(String(value));
}

/**
 * HTML tagged template. Every interpolation is HTML-escaped unless it is
 * already `SafeHtml`; arrays are rendered item by item; `null`, `undefined`
 * and `false` render as nothing.
 *
 * @example
 * const page = html`<h1>${user.name}</h1><ul>${items.map((i) => html`<li>${i}</li>`)}</ul>`;
 */
export function html(strings: TemplateStringsArray, ...values: HtmlInterpolation[]): SafeHtml {
  let out = strings[0] ?? '';
  for (let i = 0; i < values.length; i++) {
    out += renderInterpolation(values[i]) + (strings[i + 1] ?? '');
  }
  return mint(out);
}

/**
 * Escape hatch: trust `markup` as-is. `justification` must say why the markup
 * cannot carry attacker-controlled data (for example "static template read
 * from the app's own build output"). Every call site is listed by
 * `pledge audit` and needs a `// SAFETY:` comment.
 */
export function unsafeHtml(markup: string, justification: string): SafeHtml {
  if (typeof markup !== 'string') throw new TypeError('unsafeHtml: markup must be a string');
  if (typeof justification !== 'string' || justification.trim().length === 0) {
    throw new TypeError('unsafeHtml: a non-empty justification is required');
  }
  return mint(markup);
}

/** Escapes a plain string into `SafeHtml` text. */
export function escapeToSafeHtml(text: string): SafeHtml {
  return mint(escapeHtml(text));
}

/**
 * Runtime guard for HTML sinks: returns the markup of a `SafeHtml`, throws
 * `TypeError` for anything else (a raw string from a JavaScript caller).
 */
export function assertSafeHtml(value: unknown, sink = 'HTML sink'): string {
  if (!isSafeHtml(value)) {
    throw new TypeError(
      `${sink} accepts only SafeHtml. Build markup with the html\`\` tagged template ` +
        '(pledgestack-shared) or, for trusted static markup, unsafeHtml(markup, justification).',
    );
  }
  return value.value;
}
