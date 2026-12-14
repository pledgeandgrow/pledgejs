/** Development JSX runtime (`jsxDEV`): same output as the production one. */
import { jsx } from './jsx-runtime';
import type { Component, HtmlNode } from './node';

export { Fragment } from './jsx-runtime';
export type { JSX } from './jsx-runtime';

export function jsxDEV(type: string | Component<never>, props: Record<string, unknown> | null, key?: unknown): HtmlNode {
  return jsx(type, props, key);
}
