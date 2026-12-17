import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The kit's React entry and client navigation run in the browser. Importing
 * the `pledgestack-shared` package index from them pulls in Node-only build
 * helpers (esbuild, fs), and the browser bundle fails. Browser code imports
 * a shared subpath instead (`pledgestack-shared/pledge`, `/access-evidence`,
 * `/safe-html`).
 */
describe('browser bundles', () => {
  it('pledgestack/kit/react bundles for the browser', async () => {
    const entry = fileURLToPath(new URL('./react.tsx', import.meta.url));
    const out = await build({
      stdin: { contents: `export * from ${JSON.stringify(entry)};`, resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'js' },
      bundle: true, platform: 'browser', format: 'esm', write: false, logLevel: 'silent', jsx: 'automatic',
      external: ['react', 'react-dom', 'react/jsx-runtime'],
    });
    expect(out.errors).toEqual([]);
  }, 30_000);
});
