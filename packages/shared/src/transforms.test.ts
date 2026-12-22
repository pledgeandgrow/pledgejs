import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { stubAssetImports, isAssetSpecifier, devImportMapScript, writeTransformedCode } from './transforms';
import { splitDocumentMarkup } from './renderer';

describe('isAssetSpecifier', () => {
  it('matches stylesheets and common asset extensions', () => {
    for (const spec of [
      './globals.css',
      '../theme.scss',
      './logo.png',
      './font.woff2',
      './doc.pdf',
      './styles.css?inline',
    ]) {
      expect(isAssetSpecifier(spec), spec).toBe(true);
    }
  });

  it('does not match JavaScript/TypeScript modules', () => {
    for (const spec of ['./utils', './lib.ts', './comp.tsx', 'react', './mod.js']) {
      expect(isAssetSpecifier(spec), spec).toBe(false);
    }
  });
});

describe('stubAssetImports', () => {
  it('stubs side-effect CSS imports so Node can load the module', () => {
    const code = `import { jsxDEV } from "react/jsx-dev-runtime";\nimport "./globals.css";\nexport default function L() {}`;
    const out = stubAssetImports(code);
    expect(out).not.toContain('import "./globals.css"');
    expect(out).toContain('react/jsx-dev-runtime');
    expect(out).toContain('export default function L() {}');
  });

  it('stubs default imports with a CSS-module proxy for .module.css', () => {
    const out = stubAssetImports(`import styles from './card.module.css';`);
    expect(out).toContain('const styles = new Proxy(');
  });

  it('stubs default asset imports with the specifier string', () => {
    const out = stubAssetImports(`import logo from './logo.png';`);
    expect(out).toContain(`const logo = "./logo.png";`);
  });

  it('stubs namespace, named, re-export and dynamic asset imports', () => {
    expect(stubAssetImports(`import * as ns from './x.svg';`)).toContain('const ns = { default:');
    const named = stubAssetImports(`import { a, b as c } from './x.css';`);
    expect(named).toContain('const a = undefined;');
    expect(named).toContain('const c = undefined;');
    expect(stubAssetImports(`export { x } from './x.css';`)).not.toContain("from './x.css'");
    expect(stubAssetImports(`const m = await import('./x.css');`)).toContain('Promise.resolve({ default:');
  });

  it('leaves ordinary JS imports untouched', () => {
    const code = `import { x } from './utils';\nimport React from 'react';\nexport const y = x;`;
    expect(stubAssetImports(code)).toBe(code);
  });
});

describe('splitDocumentMarkup', () => {
  it('splits a React-rendered document (with doctype) into head and body', () => {
    const html = '<!DOCTYPE html><html lang="en"><head><style>.x{color:red}</style><title>T</title></head><body><nav>N</nav><main>M</main></body></html>';
    const doc = splitDocumentMarkup(html);
    expect(doc).not.toBeNull();
    expect(doc!.head).toContain('<style>.x{color:red}</style>');
    expect(doc!.head).toContain('<title>T</title>');
    expect(doc!.body).toContain('<nav>N</nav>');
    expect(doc!.body).toContain('<main>M</main>');
    expect(doc!.body).not.toContain('<head');
  });

  it('handles documents without a doctype', () => {
    const doc = splitDocumentMarkup('<html><head></head><body><p>hi</p></body></html>');
    expect(doc?.body).toContain('<p>hi</p>');
  });

  it('returns null for non-document content', () => {
    expect(splitDocumentMarkup('<div><p>fragment</p></div>')).toBeNull();
    expect(splitDocumentMarkup('')).toBeNull();
  });
});

describe('devImportMapScript', () => {
  it('maps bare specifiers to esm.sh and the bundled client runtime', () => {
    const tag = devImportMapScript({ react: '19.3.0', reactDom: '19.3.0' });
    expect(tag).toContain('<script type="importmap">');
    expect(tag).toContain('"react":"https://esm.sh/react@19.3.0"');
    expect(tag).toContain('"react-dom/client":"https://esm.sh/react-dom@19.3.0/client"');
    expect(tag).toContain('"pledgestack-client":"/node_modules/pledgestack/dist/client.js"');
  });

  it('falls back to unversioned specifiers without versions', () => {
    const tag = devImportMapScript();
    expect(tag).toContain('"react":"https://esm.sh/react"');
  });

  it('with pledgepack dev tooling: React dev builds, react-refresh, then refresh runtime, overlay and HMR client after the map', () => {
    const tag = devImportMapScript({ react: '19.3.0', reactDom: '19.3.0', reactRefresh: '0.19.0' }, { fastRefresh: true });
    expect(tag).toContain('"react":"https://esm.sh/react@19.3.0?dev"');
    expect(tag).toContain('"react-dom/client":"https://esm.sh/react-dom@19.3.0/client?dev"');
    expect(tag).toContain('"react-refresh/runtime":"https://esm.sh/react-refresh@0.19.0/runtime?dev"');
    const map = tag.indexOf('type="importmap"');
    const refresh = tag.indexOf('/__pledge_refresh_runtime.js');
    const overlay = tag.indexOf('/__pledge__/dev-overlay.js');
    const hmr = tag.indexOf('/__pledge_hmr_client.js');
    expect(map).toBeGreaterThan(-1);
    expect(refresh).toBeGreaterThan(map);
    expect(overlay).toBeGreaterThan(refresh);
    expect(hmr).toBeGreaterThan(overlay);
    const noRefresh = devImportMapScript({}, { fastRefresh: false });
    expect(noRefresh).not.toContain('react-refresh');
    expect(noRefresh).toContain('/__pledge_hmr_client.js');
  });

  it('shares pledgepack\'s pre-bundled React (handoff 5 .pledge-deps) with react-dom', () => {
    const tag = devImportMapScript({ react: '19.3.0', reactDom: '19.3.0' }, { fastRefresh: true }, ['react.js', 'react_jsx-dev-runtime.js', 'react-refresh_runtime.js', 'pledgestack_client.js']);
    const map = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(tag)![1]) as { imports: Record<string, string> };
    expect(map.imports.react).toBe('/node_modules/.pledge-deps/react.js');
    expect(map.imports['react/jsx-dev-runtime']).toBe('/node_modules/.pledge-deps/react_jsx-dev-runtime.js');
    expect(map.imports['react-refresh/runtime']).toBe('/node_modules/.pledge-deps/react-refresh_runtime.js');
    // Not pre-bundled: stays on esm.sh, with React resolved through this map.
    expect(map.imports['react/jsx-runtime']).toBe('https://esm.sh/react@19.3.0/jsx-runtime?dev');
    expect(map.imports['react-dom/client']).toBe('https://esm.sh/react-dom@19.3.0/client?dev&external=react');
    // Without .pledge-deps nothing changes.
    expect(devImportMapScript({ react: '19.3.0' }, { fastRefresh: true }, [])).toContain('"react":"https://esm.sh/react@19.3.0?dev"');
  });
});

describe('writeTransformedCode', () => {
  it('gives each dev write its own URL, even in the same millisecond', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-write-'));
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      const file = join(dir, 'page.tsx');
      const first = await writeTransformedCode(file, 'export default 1;', true);
      expect(await writeTransformedCode(file, 'export default 2;', true)).not.toBe(first);
    } finally {
      now.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
