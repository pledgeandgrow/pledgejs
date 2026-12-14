/**
 * `pledge typegen` — writes the typed-routes declaration
 * (`.pledge/__pledge_route_types.d.ts`) without building: every page route
 * with its params, and the `search` schema of each page that exports one.
 * `pledge dev` keeps the file current and `pledge build` rewrites it; this
 * command is for CI and editors (`pledge typegen && tsc --noEmit`).
 *
 * Exit code 1 when a `definePage()` pattern does not match its page's route.
 */
import { join, relative } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';

export interface TypegenResult {
  /** Path of the written declaration file. */
  path: string;
  /** Problems found in the pages (a `definePage()` pattern that is not the page's route). */
  problems: string[];
}

export async function typegenCommand(config: PledgeConfig): Promise<TypegenResult> {
  const { writeRouteTypes, RouteTypesError } = await import('pledgestack-core');
  let path: string;
  let problems: string[] = [];
  try {
    path = await writeRouteTypes(config);
  } catch (err) {
    if (!(err instanceof RouteTypesError)) throw err;
    problems = err.problems;
    path = join(config.rootDir, config.outDir, '__pledge_route_types.d.ts');
  }
  const shown = relative(config.rootDir, path) || path;
  if (problems.length) {
    console.error(`\n  \x1b[31m✗\x1b[0m Route types written to ${shown}, with problems:`);
    for (const p of problems) console.error(`    ${p.split(config.rootDir).join('.')}`);
    console.error('');
  } else {
    console.log(`\n  \x1b[32m✓\x1b[0m Route types written to ${shown}\n`);
  }
  return { path, problems };
}
