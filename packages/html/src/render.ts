/**
 * `renderToHtml()`: walks what `jsx()` built and writes HTML. Function
 * components run once, async ones are awaited in place, sibling subtrees
 * render concurrently (so independent loaders don't wait on each other).
 *
 * The security rules are listed in docs/design/html-renderer-and-sprouts.md;
 * every rule throws or neutralises at render time, never silently writes
 * unsafe output.
 */
import {
  FORM_CSRF_FIELD,
  SPROUT_TAG,
  assertSafeHtml,
  maskCsrfToken,
  isSafeHtml,
  isSafeUrlValue,
  serializeSproutProps,
  splitSproutProps,
  sproutInfoOf,
  type SproutInfo,
} from 'pledgestack-shared';
import {
  ATTR_NAME_RE,
  RAW_TEXT_ELEMENTS,
  TAG_NAME_RE,
  URL_ATTRIBUTES,
  VOID_ELEMENTS,
  checkRawText,
  escapeHtml,
  sanitizeUrl,
  styleToString,
} from './escape';
import { isHtmlNode, type Child, type Component, type HtmlNode } from './node';
import { renderSproutHtml } from './sprout-runtime';

/** Thrown for markup the renderer refuses to write; the message says which element and why. */
export class HtmlRenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HtmlRenderError';
  }
}

export interface RenderOptions {
  /** Called once per sprout rendered (the adapter collects them for the page's script plan). */
  onSprout?: (info: SproutInfo) => void;
}

const MAX_DEPTH = 1024;
const REACT_ELEMENT = new Set([Symbol.for('react.element'), Symbol.for('react.transitional.element')]);

const ATTR_ALIASES: Record<string, string> = { className: 'class', htmlFor: 'for', tabIndex: 'tabindex', acceptCharset: 'accept-charset', httpEquiv: 'http-equiv' };
/** Props that never become attributes. */
const SKIPPED_PROPS = new Set(['children', 'key', 'dangerouslySetInnerHTML']);

interface State {
  opts: RenderOptions;
}

/** Renders `node` to an HTML string. */
export async function renderToHtml(node: Child, opts: RenderOptions = {}): Promise<string> {
  return renderChild(node, { opts }, 0, '');
}

async function renderChild(node: Child, state: State, depth: number, parent: string): Promise<string> {
  if (depth > MAX_DEPTH) throw new HtmlRenderError(`components nested more than ${MAX_DEPTH} deep (a component that renders itself?)`);
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string') return escapeHtml(node);
  if (typeof node === 'number' || typeof node === 'bigint') return String(node);
  if (node instanceof Promise) return renderChild((await (node as Promise<unknown>)) as Child, state, depth + 1, parent);
  if (Array.isArray(node)) {
    const parts = await Promise.all(node.map((c: Child) => renderChild(c, state, depth + 1, parent)));
    return parts.join('');
  }
  if (isSafeHtml(node)) return node.value;
  if (isHtmlNode(node)) return renderNode(node, state, depth, parent);
  if (typeof node === 'object' && node !== null) {
    const tag = (node as { $$typeof?: unknown }).$$typeof;
    if (typeof tag === 'symbol' && (REACT_ELEMENT.has(tag) || tag.description?.startsWith('react.'))) {
      throw new HtmlRenderError(
        `a React element reached the HTML renderer${parent ? ` inside <${parent}>` : ''}. This file is compiled for React: set "jsxImportSource": "pledgestack/html" in tsconfig, or, if it needs React (hooks, state), make it a sprout (*.sprout.tsx + sprout()).`,
      );
    }
    if (Symbol.iterator in node) return renderChild([...(node as Iterable<Child>)], state, depth, parent);
  }
  throw new HtmlRenderError(`cannot render ${typeof node === 'function' ? 'a function (did you mean <Component /> instead of {Component}?)' : `a ${Object.prototype.toString.call(node).slice(8, -1)}`}${parent ? ` inside <${parent}>` : ''}`);
}

async function renderNode(node: HtmlNode, state: State, depth: number, parent: string): Promise<string> {
  const { type, props } = node;
  if (typeof type === 'function') {
    const sprout = sproutInfoOf(type);
    if (sprout) return renderSprout(sprout, props, state);
    const out = await (type as Component<Record<string, unknown>>)(props);
    return renderChild(out, state, depth + 1, parent);
  }
  if (typeof type !== 'string' || !TAG_NAME_RE.test(type)) {
    throw new HtmlRenderError(`invalid element name ${JSON.stringify(type)}`);
  }
  const tag = type;
  const lower = tag.toLowerCase();
  if (lower === SPROUT_TAG) throw new HtmlRenderError(`<${SPROUT_TAG}> is written by the renderer; use sprout() instead`);

  const attrs = renderAttributes(tag, props);
  if (VOID_ELEMENTS.has(lower)) {
    if (hasChildren(props.children) || props.dangerouslySetInnerHTML !== undefined) {
      throw new HtmlRenderError(`<${tag}> is a void element and cannot have children`);
    }
    return `<${tag}${attrs}>`;
  }

  let inner: string;
  if (props.dangerouslySetInnerHTML !== undefined) {
    if (hasChildren(props.children)) throw new HtmlRenderError(`<${tag}>: use children or dangerouslySetInnerHTML, not both`);
    const dsih = props.dangerouslySetInnerHTML as { __html?: unknown };
    inner = assertSafeHtml(dsih?.__html, `<${tag}> dangerouslySetInnerHTML.__html`);
    if (RAW_TEXT_ELEMENTS.has(lower)) checkRawText(lower, inner);
  } else if (RAW_TEXT_ELEMENTS.has(lower)) {
    inner = rawTextChildren(lower, props.children);
  } else {
    inner = await renderChild(props.children as Child, state, depth + 1, tag);
  }
  return `<${tag}${attrs}>${inner}</${tag}>`;
}

function hasChildren(children: unknown): boolean {
  if (children === undefined || children === null || typeof children === 'boolean') return false;
  if (Array.isArray(children)) return children.some(hasChildren);
  return true;
}

/** `<script>`/`<style>` content: strings only, checked for an early end tag. */
function rawTextChildren(tag: string, children: unknown): string {
  const parts = (Array.isArray(children) ? children.flat(Infinity) : [children]).filter((c) => c !== undefined && c !== null && c !== false);
  for (const c of parts) {
    if (typeof c !== 'string' && typeof c !== 'number') {
      throw new HtmlRenderError(`<${tag}> children must be text (got ${isHtmlNode(c) ? 'an element' : typeof c})`);
    }
  }
  try {
    return checkRawText(tag, parts.join(''));
  } catch (err) {
    throw new HtmlRenderError((err as Error).message);
  }
}

function renderAttributes(tag: string, props: Record<string, unknown>): string {
  let out = '';
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(props)) {
    if (SKIPPED_PROPS.has(key)) continue;
    if (key === 'ref') throw new HtmlRenderError(`<${tag}>: ref is not supported on the server (refs need the browser; use a sprout)`);
    if (/^on/i.test(key)) {
      throw new HtmlRenderError(`<${tag}>: ${key} is not supported. Pages ship no JavaScript, and inline handlers are blocked by the CSP; put interactive parts in a sprout.`);
    }
    if (!ATTR_NAME_RE.test(key)) throw new HtmlRenderError(`<${tag}>: invalid attribute name ${JSON.stringify(key)}`);
    const name = ATTR_ALIASES[key] ?? key;
    const lname = name.toLowerCase();
    if (seen.has(lname)) throw new HtmlRenderError(`<${tag}>: attribute ${name} given twice (${key})`);
    seen.add(lname);
    if (value === undefined || value === null) continue;
    // `aria-*` and enumerated attributes take the words "true"/"false": a bare
    // `aria-expanded` means "unset", and dropping `draggable={false}` leaves
    // the element's default (images and links drag).
    if (typeof value === 'boolean' && (lname.startsWith('aria-') || ENUMERATED_BOOLEAN_ATTRIBUTES.has(lname))) {
      out += ` ${name}="${value}"`;
      continue;
    }
    if (value === false) continue;
    if (value === true) {
      out += ` ${name}`;
      continue;
    }
    let text: string;
    if (lname === 'srcdoc') {
      // The frame document is same-origin HTML: an escaped string is decoded
      // back into markup by the browser, so only SafeHtml is accepted.
      if (!isSafeHtml(value)) throw new HtmlRenderError(`<${tag}> srcdoc accepts only SafeHtml (html\`…\` or unsafeHtml()), never a string`);
      text = value.value;
    } else if (lname === 'style' && typeof value === 'object' && !isSafeUrlValue(value)) {
      try {
        text = styleToString(value as Record<string, unknown>);
      } catch (err) {
        throw new HtmlRenderError(`<${tag}> ${(err as Error).message}`);
      }
      if (!text) continue;
    } else if (typeof value === 'string') {
      text = value;
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new HtmlRenderError(`<${tag}> ${name}=${value} is not a finite number`);
      text = String(value);
    } else if (typeof value === 'bigint') {
      text = String(value);
    } else if (isSafeUrlValue(value)) {
      text = (value as { href: string }).href;
    } else {
      throw new HtmlRenderError(`<${tag}> ${name}: cannot write ${typeof value === 'function' ? 'a function' : 'an object'} as an attribute value`);
    }
    if (lname === 'value' && tag.toLowerCase() === 'input' && props.name === FORM_CSRF_FIELD && typeof value === 'string') {
      // A hand-written `<input name="_csrf" value={token}>` is masked like the
      // framework's own forms: fresh bytes on every response, so compressed
      // pages never leak the token through their length (BREACH).
      text = maskCsrfToken(text);
    } else if (lname === 'content' && tag.toLowerCase() === 'meta' && META_REFRESH_RE.test(text)) {
      // `<meta http-equiv="refresh" content="0; url=…">`: browsers also accept
      // the URL without `url=` and wrapped in quotes.
      text = text.replace(META_REFRESH_RE, (_m, delay: string, u: string) => `${delay}${sanitizeUrl(u.trim().replace(/^(['"])(.*)\1$/, '$2'))}`);
    } else if (URL_ATTRIBUTES.has(lname)) {
      text = sanitizeUrl(text);
    } else if (lname === 'srcset' || lname === 'imagesrcset') {
      text = text.split(',').map((part) => {
        const [url = '', ...rest] = part.trim().split(/\s+/);
        return [sanitizeUrl(url), ...rest].join(' ');
      }).join(', ');
    }
    out += ` ${name}="${escapeHtml(text)}"`;
  }
  return out;
}

/** Attributes whose value is the word "true" or "false", not presence. */
const ENUMERATED_BOOLEAN_ATTRIBUTES = new Set(['draggable', 'spellcheck', 'contenteditable']);

/** `delay;` or `delay,` then an optional `url=`: what browsers parse as a refresh target. */
const META_REFRESH_RE = /^(\s*\d+(?:\.\d*)?\s*[;,]\s*(?:url\s*=\s*)?)(.*)$/is;

async function renderSprout(info: SproutInfo, props: Record<string, unknown>, state: State): Promise<string> {
  const { own, grow, growMedia } = splitSproutProps(info.name, props);
  const json = serializeSproutProps(info.name, own, info.maxPropsBytes);
  state.opts.onSprout?.(info);
  // The browser and the server render from the same (JSON round-tripped)
  // props, so a Date prop is a string on both sides and hydration matches.
  const inner = info.ssr ? await renderSproutHtml(info, JSON.parse(json) as Record<string, unknown>) : '';
  let attrs = ` data-sprout="${escapeHtml(info.name)}" data-grow="${grow}"`;
  if (growMedia) attrs += ` data-grow-media="${escapeHtml(growMedia)}"`;
  if (!info.ssr) attrs += ' data-ssr="0"';
  attrs += ` data-props="${escapeHtml(json)}"`;
  return `<${SPROUT_TAG}${attrs}>${inner}</${SPROUT_TAG}>`;
}
