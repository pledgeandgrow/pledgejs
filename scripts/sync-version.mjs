#!/usr/bin/env node
/**
 * Copies the `pledgestack` version from packages/cli/package.json to the other
 * places that carry it: PLEDGE_VERSION and its line in the public API report.
 * `pnpm version-packages` runs it right after `changeset version`, so a version
 * bump passes `pnpm check:release` and the API report check as it is.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(ROOT, 'packages', 'cli', 'package.json'), 'utf8'));

for (const [file, pattern] of [
  ['packages/shared/src/constants.ts', /(PLEDGE_VERSION\s*=\s*')[^']+(')/],
  ['api/pledgestack.api.md', /(const PLEDGE_VERSION = ")[^"]+(")/],
]) {
  const path = join(ROOT, file);
  const before = readFileSync(path, 'utf8');
  if (!pattern.test(before)) {
    console.error(`sync-version: no PLEDGE_VERSION found in ${file}`);
    process.exit(1);
  }
  const after = before.replace(pattern, `$1${version}$2`);
  if (after !== before) writeFileSync(path, after);
  console.log(`${file}: ${version}`);
}
