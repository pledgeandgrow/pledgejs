import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
// @ts-expect-error a plain script without types
import { pages } from '../../../scripts/gen-reference.mjs';

it('docs/config.md and docs/cli.md match the source (node scripts/gen-reference.mjs writes them)', async () => {
  const root = resolve(fileURLToPath(import.meta.url), '../../../..');
  for (const [file, text] of Object.entries((await pages()) as Record<string, string>)) {
    expect(readFileSync(resolve(root, file), 'utf8').replace(/\r\n/g, '\n') === text, `${file} is out of date`).toBe(true);
    expect(text).not.toContain('(no description)');
  }
});
