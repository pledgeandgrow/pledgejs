/**
 * Generates templates/.integrity.json — sha256 for every shipped template
 * file (SECURITY-100 G-63). Runs as part of `pnpm build` so the manifest is
 * always fresh when the package is packed; scaffold() verifies files
 * against it before copying, so a tampered template can't ship silently.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'templates');
const MANIFEST = '.integrity.json';

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (entry !== MANIFEST) yield p;
  }
}

const files = {};
for (const file of walk(root)) {
  const rel = relative(root, file).replaceAll('\\', '/');
  files[rel] = createHash('sha256').update(readFileSync(file)).digest('hex');
}

writeFileSync(
  join(root, MANIFEST),
  JSON.stringify({ version: 1, generated: new Date().toISOString(), files }, null, 2) + '\n',
);
console.log(`integrity manifest: ${Object.keys(files).length} template files hashed`);
