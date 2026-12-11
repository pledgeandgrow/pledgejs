// Re-export shared (MiddlewareResult comes from here)
export * from 'pledgestack-shared';
// Re-export core
export * from 'pledgestack-core';
// core/src/router/types.ts independently re-declares a handful of symbols
// that also live in pledgestack-shared (HeadMetadata, RouteTree, RouteTreeNode,
// getLayoutChain) for its own internal React-shaped usage. The two star
// exports above make those names ambiguous; explicit re-exports here win over
// `export *` ambiguity per ES module semantics, so the CLI's public API
// resolves to shared's framework-agnostic versions rather than core's
// internal ones.
export type { HeadMetadata, RouteTree, RouteTreeNode } from 'pledgestack-shared';
export { getLayoutChain } from 'pledgestack-shared';
export * from './config-loader';
export * from './tailwind';
// Re-export docker helpers
export { generateDockerIgnore, type DockerfileOptions } from './commands/docker';
