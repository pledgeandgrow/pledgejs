/**
 * `pledgestack/sprout`: the sprout runtime without React. Generated sprout
 * entries import `mountSprout` from here, so a page whose sprouts are all
 * vanilla ships no framework. docs/design/html-renderer-and-sprouts.md
 */
export {
  mountSprout,
  whenReady,
  registerSproutAdapter,
  getSproutAdapter,
  type SproutAdapter,
  type SproutGrowContext,
} from './grow';
export { vanillaSprout, VANILLA_RUNTIME, type VanillaSproutDefinition, type VanillaSproutComponent } from './vanilla';
export type { GrowStrategy, SproutControlProps, SproutOptions } from 'pledgestack-shared';
// For render(): the escaping HTML template. Import it from here, not from
// pledgestack/html (the server renderer), so the sprout's browser bundle
// stays free of the renderer and of React.
export { html, unsafeHtml, isSafeHtml, type SafeHtml } from 'pledgestack-shared';
