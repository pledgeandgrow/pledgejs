/**
 * Vanilla sprouts: interactive parts written as plain DOM code (or a custom
 * element), with no framework in the browser at all
 * (docs/design/html-renderer-and-sprouts.md, "Sprout adapters").
 *
 * ```ts
 * // app/Counter.sprout.ts
 * import { html, vanillaSprout } from 'pledgestack/sprout';
 *
 * export default vanillaSprout('Counter', {
 *   render: ({ start }: { start: number }) => html`<button type="button">Clicked ${start} times</button>`,
 *   grow(el, { start }) {
 *     const button = el.querySelector('button')!;
 *     let n = start;
 *     button.addEventListener('click', () => { button.textContent = `Clicked ${++n} times`; });
 *   },
 * });
 * ```
 *
 * The page uses it like any sprout (`<Counter start={0} grow="visible" />`):
 * the server writes `render()`'s HTML inside `<pledge-sprout>` with the
 * same props checks as React sprouts, and the browser calls `grow()` when
 * the `grow` condition is met. Nothing here imports React: inside a page
 * that React renders, the wrapper uses the `createElement` React's side of
 * the framework registered (`setSproutCreateElement`).
 */
import {
  SPROUT,
  SPROUT_TAG,
  escapeHtml,
  getSproutCreateElement,
  isSafeHtml,
  makeSproutInfo,
  serializeSproutProps,
  splitSproutProps,
  type SproutControlProps,
  type SproutInfo,
  type SproutOptions,
} from 'pledgestack-shared';
import { registerSproutAdapter } from './grow';

/** What a vanilla sprout does on the server and in the browser. */
export interface VanillaSproutDefinition<P extends Record<string, unknown>> {
  /**
   * The sprout's first HTML, rendered on the server by `pledgestack/html`
   * with all of its rules: an `html\`…\`` template result (interpolations
   * are escaped), a string (escaped as text) or `pledgestack/html` JSX.
   * In a page that React renders (a `render: 'react'` app, or a build
   * whose bundler compiles pages for React), only the first two work.
   * Leave it out to render everything in the browser (`ssr` is then off).
   */
  render?(props: P): unknown;
  /**
   * Makes the sprout live. `el` is its `<pledge-sprout>` element; with
   * `hydrated: true` it holds `render()`'s HTML, otherwise it is empty and
   * `grow` builds the DOM itself. Use DOM APIs (`textContent`,
   * `createElement`), not `innerHTML` with data: the page's Trusted Types
   * policy refuses it.
   */
  grow(el: HTMLElement, props: P, ctx: { hydrated: boolean }): void;
}

/** A component made by `vanillaSprout()`; use it in `render: 'html'` pages. */
export interface VanillaSproutComponent<P extends Record<string, unknown>> {
  (props: P & SproutControlProps): never;
  readonly sproutName: string;
  readonly definition: VanillaSproutDefinition<P>;
  readonly [SPROUT]: SproutInfo;
}

/** Runtime name recorded on vanilla sprouts. */
export const VANILLA_RUNTIME = 'vanilla';

/**
 * Marks `definition` as a sprout named `name` (the file name,
 * `Counter.sprout.ts` → `Counter`) that grows without any framework.
 * Options are `sprout()`'s, minus `runtime`; `ssr` defaults to whether
 * `render` is given.
 */
export function vanillaSprout<P extends Record<string, unknown>>(
  name: string,
  definition: VanillaSproutDefinition<P>,
  options: Omit<SproutOptions, 'runtime'> = {},
): VanillaSproutComponent<P> {
  if (!definition || typeof definition.grow !== 'function') throw new TypeError(`vanillaSprout(${JSON.stringify(name)}): expected { render?, grow }`);
  if (definition.render !== undefined && typeof definition.render !== 'function') throw new TypeError(`vanillaSprout(${JSON.stringify(name)}): render must be a function`);
  const ssr = options.ssr ?? definition.render !== undefined;
  if (ssr && !definition.render) throw new Error(`vanillaSprout(${JSON.stringify(name)}): ssr: true needs a render function`);
  const info = makeSproutInfo(name, definition, { ...options, ssr, runtime: VANILLA_RUNTIME });
  // pledgestack/html renders sprouts from their info and never calls this;
  // React does, when it renders the page.
  const Wrapper = ((props: P & SproutControlProps) => {
    const createElement = getSproutCreateElement();
    if (!createElement) throw new Error(`vanilla sprout ${name} was called as a component outside a React-rendered page. Render it from a pledgestack/html page (<${name} />).`);
    const { own, grow, growMedia } = splitSproutProps(name, props);
    const json = serializeSproutProps(name, own, info.maxPropsBytes);
    const attrs: Record<string, unknown> = { 'data-sprout': name, 'data-grow': grow };
    if (growMedia) attrs['data-grow-media'] = growMedia;
    if (!ssr) attrs['data-ssr'] = '0';
    attrs['data-props'] = json;
    if (ssr) attrs.dangerouslySetInnerHTML = { __html: reactPageMarkup(name, definition.render!(JSON.parse(json) as P)) };
    return createElement(SPROUT_TAG, attrs);
  }) as unknown as VanillaSproutComponent<P>;
  Object.defineProperty(Wrapper, SPROUT, { value: info, enumerable: false });
  Object.defineProperty(Wrapper, 'name', { value: `VanillaSprout(${name})` });
  return Object.assign(Wrapper, { sproutName: name, definition });
}

/**
 * `render()`'s markup when React renders the page: React renders
 * synchronously, so only the synchronous results are accepted (an `html`
 * template result, or text, which is escaped). JSX from `pledgestack/html`
 * needs the page to be rendered by `pledgestack/html`.
 */
function reactPageMarkup(name: string, out: unknown): string {
  if (out === null || out === undefined || out === false) return '';
  if (isSafeHtml(out)) return out.value;
  if (typeof out === 'string' || typeof out === 'number') return escapeHtml(String(out));
  throw new Error(`vanilla sprout ${name}: in a page that React renders, render() must return an html\`…\` template result or a string`);
}

registerSproutAdapter(VANILLA_RUNTIME, {
  grow(el, component, props, { hydrate }) {
    (component as VanillaSproutDefinition<Record<string, unknown>>).grow(el, props, { hydrated: hydrate });
  },
});
