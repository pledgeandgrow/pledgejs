/**
 * The automatic JSX runtime: `"jsxImportSource": "pledgestack/html"` makes
 * TypeScript and the bundler compile `<div class="x">…</div>` to
 * `jsx('div', { class: 'x', children: … })` from here.
 */
import type { SafeHtml, SPROUT, SproutInfo } from 'pledgestack-shared';
import { createNode, Fragment, type Child, type Component, type HtmlNode } from './node';

export { Fragment };

export function jsx(type: string | Component<never>, props: Record<string, unknown> | null, key?: unknown): HtmlNode {
  void key; // keys only matter to a client-side diff; the server renders once.
  return createNode(type, props);
}

export const jsxs = jsx;

/** Style objects: camelCase or kebab-case properties, `--custom` properties. */
export type StyleObject = Record<string, string | number | null | undefined | false>;

/** Attributes common to every element. Unknown attributes are allowed (`data-*`, `aria-*`, SVG). */
export interface HtmlAttributes {
  children?: Child;
  class?: string;
  className?: string;
  id?: string;
  style?: string | StyleObject;
  title?: string;
  lang?: string;
  dir?: 'ltr' | 'rtl' | 'auto';
  hidden?: boolean | 'until-found';
  tabindex?: number | string;
  tabIndex?: number | string;
  role?: string;
  slot?: string;
  /** Only `SafeHtml` (the `html` template or `unsafeHtml(markup, justification)`). */
  dangerouslySetInnerHTML?: { __html: SafeHtml };
  /**
   * Inline event handlers are not supported: they need JavaScript in the
   * browser, which pages don't ship. Put interactive parts in a sprout.
   */
  [handler: `on${string}`]: never;
  [attribute: string]: unknown;
}

// eslint-disable-next-line @typescript-eslint/no-namespace
export namespace JSX {
  export type Element = HtmlNode;
  /**
   * Components may be async (the renderer awaits them in place). Sprouts and
   * `island()` components are React components: they are valid here too, and
   * the renderer hands them to their runtime.
   */
  export type ElementType =
    | string
    | ((props: never) => Child | Promise<Child>)
    | (((props: never) => unknown) & { readonly [SPROUT]: SproutInfo })
    | (((props: never) => unknown) & { readonly islandName: string });
  export interface ElementChildrenAttribute {
    children: unknown;
  }
  export interface IntrinsicAttributes {
    key?: string | number | bigint | null;
  }
  export interface IntrinsicElements {
    [tag: string]: HtmlAttributes;
  }
}
