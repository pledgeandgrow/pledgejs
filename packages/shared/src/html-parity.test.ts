import { describe, expect, it } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** ROADMAP-2 goal 116: the normalizer e2e-smoke uses to diff `pledge dev` and `pledge start` HTML. */
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { normalizeForParity, parityDiff } = (await import(pathToFileURL(join(repoRoot, 'scripts', 'html-parity.mjs')).href)) as {
  normalizeForParity: (h: string) => string;
  parityDiff: (a: string, b: string) => { at: number; dev: string; start: string } | null;
};

const dev = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Home</title>
  <script type="module" src="/@pledge/client" nonce="abc"></script><script type="module" nonce="abc">import "/__pledge__/dev-overlay.js"</script>
  <link rel="stylesheet" href="/app/globals.css"></head>
  <body><div id="__pledge_root__"><main><h1>Hi</h1><form><input type="hidden" name="_csrf" value="dev-token"></form></main></div>
  <script nonce="abc">window.__PLEDGE_ROUTE__ = {"pattern":"/"}</script></body></html>`;
const start = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Home</title><link rel="modulepreload" href="/__pledge__/client/a.js" integrity="sha384-x" nonce="zz"><link rel="stylesheet" href="/__pledge__/client/s.css" integrity="sha384-y"></head><body><div id="__pledge_root__"><main><h1>Hi</h1><form><input type="hidden" name="_csrf" value="prod-token"></form></main></div><script type="module" src="/__pledge__/client/a.js" integrity="sha384-x" nonce="zz"></script></body></html>`;

describe('dev/prod HTML parity normalizer (goal 116)', () => {
  it('equal pages differ only in loaders and per-request values', () => {
    expect(parityDiff(normalizeForParity(dev), normalizeForParity(start))).toBeNull();
  });

  it('a content difference is reported with its position', () => {
    const d = parityDiff(normalizeForParity(dev.replace('<h1>Hi</h1>', '<h1>Hi!</h1>')), normalizeForParity(start));
    expect(d).not.toBeNull();
    expect(d!.dev).toContain('Hi!');
    expect(parityDiff(normalizeForParity(dev.replace('lang="en"', 'lang="fr"')), normalizeForParity(start))).not.toBeNull();
  });
});
