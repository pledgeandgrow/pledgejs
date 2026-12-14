/** The values a page renders: what `jsx()` builds and what `renderToHtml()` walks. */
import type { SafeHtml } from 'pledgestack-shared';

/** Marks objects built by this package's `jsx()` (a symbol, so JSON input can never forge one). */
export const HTML_NODE = Symbol.for('pledgestack.html.node');

/** A function component: props in, children out (may be async). */
export type Component<P = Record<string, unknown>> = (props: P) => Child | Promise<Child>;

/** An element built by `jsx()`. */
export interface HtmlNode {
  readonly $$html: typeof HTML_NODE;
  readonly type: string | Component<never>;
  readonly props: Record<string, unknown>;
}

/** Anything a component may return or pass as children. */
export type Child =
  | HtmlNode
  | SafeHtml
  | string
  | number
  | bigint
  | boolean
  | null
  | undefined
  | readonly Child[]
  | Promise<Child>;

export function isHtmlNode(value: unknown): value is HtmlNode {
  return typeof value === 'object' && value !== null && (value as { $$html?: unknown }).$$html === HTML_NODE;
}

/** Groups children without a wrapper element (`<>…</>`). */
export function Fragment(props: { children?: Child }): Child {
  return props.children;
}

export function createNode(type: string | Component<never>, props: Record<string, unknown> | null | undefined): HtmlNode {
  return { $$html: HTML_NODE, type, props: props ?? {} };
}
