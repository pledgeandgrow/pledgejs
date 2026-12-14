#!/usr/bin/env node
/**
 * Typechecks the whole PledgeStack monorepo.
 *
 * The root tsconfig.json intentionally only lists `types/**\/*.d.ts` in its
 * `include` (it exists to hold shared compiler options + path aliases for
 * every package's own tsconfig to extend) — running `tsc --noEmit` directly
 * against it, as both the old CI workflow and this package's `typecheck`
 * script used to do, only ever typechecks those two ambient declaration
 * files, never the ~500 real source files under packages/*\/src. That gap is
 * exactly how a real bug (packages/adapters/src/cloudflare.ts calling
 * edge-security.ts functions with the wrong signatures) shipped without CI
 * ever catching it.
 *
 * `tsc -b` (project references / composite build mode) was the original approach,
 * but it EMITS JS into each package's dist/ — overwriting the esbuild-bundled CLI
 * output with tsc's unbundled emit (extensionless `import('./commands/x')`
 * calls that Node ESM can't resolve, breaking `pnpm test`/`dev`/`build`).
 * `tsc -b --noEmit` doesn't work either: composite referenced projects may not
 * disable emit (TS6310). So we use `tsc --noEmit -p` per leaf project instead.
 *
 * NOTE: the packages' own `references` still apply — a `paths`-resolved import
 * into a referenced composite project is redirected to its dist/*.d.ts, so
 * this script requires `pnpm build:packages` to have run first (TS6305
 * otherwise). CI builds packages before typechecking.
 */

import { spawnSync } from 'node:child_process';

// All projects are typechecked with `tsc --noEmit -p` — no emit, no project
// references needed (the root tsconfig's `paths` resolve workspace imports to
// source files directly). Listed by tsconfig path.
const PROJECTS = [
  // Pulls in shared/core/server/client/auth/state/api/a11y/overlay/seo/
  // image/font/mdx/og/sitemap/rss/ws/adapters/privacy/bundler-* transitively
  // via the root tsconfig's path aliases.
  'packages/cli/tsconfig.json',
  // Not referenced by pledgestack-core (would create a circular project
  // reference — renderer-react depends on core, not the other way around), so
  // it needs its own invocation to be checked at all.
  'packages/renderer-react/tsconfig.json',
  // Leaf plugins only reached via `export *` re-exports in the CLI. A bare
  // re-export doesn't always force the target's own bodies through contextual
  // checks reliably, so list them explicitly — packages/mdx shipped a
  // `config.mdx` bug that only `tsc --build` caught.
  'packages/mdx/tsconfig.json',
  'packages/content/tsconfig.json',
  'packages/deploy/tsconfig.json',
  'packages/secret/tsconfig.json',
  'packages/kit/tsconfig.json',
  // Standalone (not part of the composite/project-reference graph).
  'packages/eslint-plugin-pledge/tsconfig.json',
  'packages/create-pledge-app/tsconfig.json',
  // Compile-fail tests for the typed sinks (ROADMAP goals 34-37, 40): every
  // `@ts-expect-error` there must still be an error (TS2578 otherwise).
  'typetests/tsconfig.json',
  // The docs site (site/): its pages render site/lib/generated/content.ts,
  // written below from the Markdown before the check.
  'site/tsconfig.json',
  // The case-study app, typechecked the way an app outside the monorepo
  // would be: through its node_modules and the packages' built types.
  'examples/ops-console/tsconfig.json',
];

let failed = false;

function run(label, command, args) {
  console.log(`\n\x1b[1m\x1b[36m→ ${label}\x1b[0m`);
  // On Windows, npx resolves to npx.cmd, which requires shell:true to spawn —
  // but passing shell:true with a separate args array is deprecated (Node
  // warns it can't escape them safely), so join into one string ourselves.
  const result = process.platform === 'win32'
    ? spawnSync([command, ...args].join(' '), { stdio: 'inherit', shell: true })
    : spawnSync(command, args, { stdio: 'inherit' });
  if (result.status !== 0) {
    failed = true;
    console.error(`\x1b[31m✗ ${label} failed\x1b[0m`);
  }
}

run('site content (gen-content.mjs)', 'node', ['site/scripts/gen-content.mjs']);

for (const tsconfig of PROJECTS) {
  run(tsconfig, 'npx', ['tsc', '--noEmit', '-p', tsconfig]);
}

if (failed) {
  console.error('\n\x1b[31m✗ Typecheck failed.\x1b[0m\n');
  process.exit(1);
}

console.log('\n\x1b[32m✓ No type errors found across the workspace.\x1b[0m\n');
