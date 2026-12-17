export * from './hydrate';
export * from './router';
// Typed links (ROADMAP-2 goal 125): build hrefs for <Link> from route patterns.
export { route, type RouteHref, type RouteParams, type ValidHref } from 'pledgestack-shared';
// Typed routes: href() with typed params and search params, and typed pages.
export { href, serializeSearch, type HrefOptions, type RouteSearch, type SearchValue } from 'pledgestack-shared';
export * from './define-page';
export * from './route-chain';
export * from './navigation';
// router.ts re-exports navigation's classifyNavigation — the duplicate star
// export is ambiguous, so name it explicitly to keep it in the public API.
export { classifyNavigation } from './navigation';
export * from './error-overlay';
export * from './fast-refresh';
export * from './pledge';
export * from './hydrate-pledges';
export * from './dev-toolbar';
export * from './islands';
export * from './prefetch';
export * from './form-hooks';
export * from './concurrent';
export * from './web-vitals';
export * from './use-action-state';
export * from './selective-hydration';
export * from './error-boundary-telemetry';
export * from './use-hook';
export * from './data-hooks';
export * from './advanced-hooks';
export * from './offline-hooks';
export * from './revalidation-api';
export * from './trusted-types';
export * from './island-entry';
export * from './sprout';
export * from './vanilla';
// ROADMAP-2 goal 112: hydration mismatches reported to the dev overlay.
export { parseHydrationError, reportRecoverableError, type HydrationReport } from './hydration-report';
