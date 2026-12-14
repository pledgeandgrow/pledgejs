/**
 * pledgestack-html: PledgeStack's own server renderer. Pages and layouts are
 * `.tsx` files compiled with `"jsxImportSource": "pledgestack/html"` and
 * rendered to HTML here, without React. Interactive parts are sprouts.
 * See docs/design/html-renderer-and-sprouts.md.
 */
export { renderToHtml, HtmlRenderError, type RenderOptions } from './render';
export { Fragment, isHtmlNode, type Child, type Component, type HtmlNode } from './node';
export { registerSproutRuntime, type SproutRuntime } from './sprout-runtime';
export { sanitizeUrl, BLOCKED_URL } from './escape';
export type { HtmlAttributes, StyleObject, JSX } from './jsx-runtime';
// Markup helpers from the shared security layer: the only ways to write unescaped HTML.
export { html, unsafeHtml, isSafeHtml, type SafeHtml } from 'pledgestack-shared';
// Sprout contract (props checks, grow strategies) shared with pledgestack-client.
export {
  SproutPropsError,
  GROW_STRATEGIES,
  type GrowStrategy,
  type SproutControlProps,
  type SproutOptions,
} from 'pledgestack-shared';
