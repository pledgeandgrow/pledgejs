/** Rules for crawlers are typed: a rule that does not exist does not compile. */
import type { HeadMetadata, RobotsRules } from 'pledgestack-shared';

export const rules: RobotsRules = { index: false, maxImagePreview: 'large', maxSnippet: -1 };
export const page: HeadMetadata = { title: { absolute: 'Home' }, robots: rules };
export const text: HeadMetadata = { title: 'Home', robots: 'noindex' };

// @ts-expect-error not a rule
export const unknownRule: HeadMetadata = { robots: { noIndex: true } };
// @ts-expect-error not a size
export const unknownSize: RobotsRules = { maxImagePreview: 'huge' };
