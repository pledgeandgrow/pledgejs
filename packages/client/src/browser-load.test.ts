import { describe, it, expect } from 'vitest';
import { build } from 'esbuild';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

/** A module whose every property is a callable that returns another stub. */
function stubModule(): unknown {
  const fn = function () {
    return stubModule();
  };
  return new Proxy(fn, {
    get: (_t, key) => (key === '__esModule' ? false : stubModule()),
  });
}

// The browser loads `pledgestack/client`, which pulls in the shared barrel.
// Anything those modules run at load time runs in the browser, where there
// is no `process`: `DEFAULT_CONFIG.rootDir = process.cwd()` once broke
// hydration of every page ("process is not defined").
describe('client bundle in a browser-like global scope', () => {
  it('loads without touching process or other Node globals', async () => {
    const result = await build({
      entryPoints: [join(here, 'index.ts')],
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      alias: { 'pledgestack-shared': join(here, '../../shared/src/index.ts') },
      // Packages (react, and Node-only deps the shipped bundle tree-shakes
      // out) are stubbed: only pledgestack's own code runs here.
      packages: 'external',
      logLevel: 'silent',
    });
    const code = result.outputFiles[0].text;
    const module = { exports: {} as Record<string, unknown> };
    const window = { addEventListener() {}, removeEventListener() {}, location: { href: 'http://localhost/' } };
    runInNewContext(code, {
      module,
      exports: module.exports,
      require: () => stubModule(),
      window,
      console,
      setTimeout,
      clearTimeout,
      queueMicrotask,
      URL,
      TextEncoder,
      TextDecoder,
    });
    expect(Object.keys(module.exports).length).toBeGreaterThan(0);
  });
});
