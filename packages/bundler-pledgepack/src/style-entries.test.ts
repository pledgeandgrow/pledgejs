/** A page's stylesheets are found and built whether or not the page sends JavaScript. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ManifestV3 } from './manifest';
import { planClientEntries } from './entries';
import { routeAssetsFromManifest } from './route-assets';
import { importSpecifiers, planStyleEntries } from './style-entries';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'pledge-styles-'));
  dirs.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const FILES = {
  'app/layout.tsx': "import './globals.css';\nimport 'some-kit/ui.css';\nexport default ({ children }) => children;",
  'app/globals.css': '', 'app/nf.css': '', 'app/ge.css': '',
  'app/not-found.tsx': "import './nf.css';\nexport default () => null;",
  'app/global-error.tsx': "import './ge.css';\nexport default () => null;",
  'app/page.tsx': "export const hydration = 'none';\nexport default () => null;",
  'app/(shop)/layout.tsx': "import './shop.css';\nexport default ({ children }) => children;",
  'app/(shop)/shop.css': '',
  'app/(shop)/cart/page.tsx': "import type { X } from './types';\nimport { Card } from '@/ui/Card';\nimport '../../globals.css';\n// import './old.css';\nexport const hydration = 'islands';\nexport default () => Card;",
  'app/full/page.tsx': "export const hydration = 'full';\nexport default () => null;",
  'app/notes/page.mdx': '# Notes',
  'ui/Card.tsx': "import s from './card.module.css';\nexport { Badge } from './Badge.js';\nexport const Card = s;",
  'ui/Badge.ts': "import './badge.css';\nexport const Badge = 1;",
  'ui/card.module.css': '', 'ui/badge.css': '',
};

describe('planStyleEntries', () => {
  const plan = (root: string) => planStyleEntries(root, 'app', planClientEntries(root, 'app'), { '@': root });

  it('finds the CSS of layouts and of what a page renders, each once, layouts first', () => {
    const p = plan(app(FILES));
    expect(p.pages['app/page.tsx']).toEqual(['styles:app/layout.tsx', 'styles:app/not-found.tsx']);
    expect(p.pages['app/(shop)/cart/page.tsx']).toEqual(['styles:app/layout.tsx', 'styles:app/(shop)/layout.tsx', 'styles:app/not-found.tsx', 'styles:app/(shop)/cart/page.tsx']);
    const of = (id: string) => [...p.files[p.entries.find((e) => e.id === id)!.file].matchAll(/^import "(.*)";$/gm)].map((m) => m[1]);
    expect(of('styles:app/layout.tsx')).toEqual(['../../app/globals.css', 'some-kit/ui.css']);
    // The alias, the re-export and the module it renders; globals.css is the layout's.
    expect(of('styles:app/(shop)/cart/page.tsx')).toEqual(['../../ui/card.module.css', '../../ui/badge.css']);
  });

  it('covers the 404 page, the page for failures and .mdx pages; pages that hydrate whole have their own CSS', () => {
    const p = plan(app(FILES));
    expect(p.documents['app/not-found.tsx']).toEqual(['styles:app/layout.tsx', 'styles:app/not-found.tsx']);
    expect(p.documents['app/global-error.tsx']).toEqual(['styles:app/layout.tsx', 'styles:app/global-error.tsx']);
    expect(p.documents['app/notes/page.mdx']).toContain('styles:app/layout.tsx');
    expect(p.pages).not.toHaveProperty('app/full/page.tsx');
  });

  it('an app without CSS needs no entry', () => {
    expect(plan(app({ 'app/page.tsx': "export const hydration = 'none';\nexport default () => null;" })).entries).toEqual([]);
  });
});

it('finds stylesheets of packages whose address has no .css ending', () => {
  const pkg = (name: string, body: object) => ({ [`node_modules/${name}/package.json`]: JSON.stringify({ name, ...body }) });
  const root = app({
    'app/page.tsx': "import 'swiper/css';\nimport 'swiper/css/navigation';\nimport '@x/kit/theme';\nimport 'only-css';\nimport 'swiper';\nimport 'both';\nimport 'swiper/none';\nimport 'not-installed/css';\nexport const hydration = 'none';\nexport default () => null;",
    ...pkg('swiper', { exports: { '.': './swiper.mjs', './css': './swiper.css', './css/*': { types: './types/*.d.ts', default: './modules/*.css' } } }),
    ...pkg('@x/kit', { exports: { './*': { style: './dist/*.css', default: './dist/*.css' } } }),
    ...pkg('only-css', { main: 'index.css' }),
    ...pkg('both', { exports: { '.': { style: './index.css', import: './index.js' } } }),
  });
  const p = planStyleEntries(root, 'app', planClientEntries(root, 'app'));
  expect([...Object.values(p.files).join('').matchAll(/^import "(.*)";$/gm)].map((m) => m[1])).toEqual(['swiper/css', 'swiper/css/navigation', '@x/kit/theme', 'only-css']);
});

it('importSpecifiers reads imports, re-exports and import(), not comments or types', () => {
  expect(importSpecifiers("import a from './a';\nimport './b.css'\nexport * from './c';\nconst d = import('./d');\n/* import './e' */\nimport type { F } from './f';\nconst url = 'https://x.test'; import './g';"))
    .toEqual(['./a', './b.css', './c', './d', './g']);
});

it("a full page's own rules come after its layouts'", () => {
  const root = app(FILES);
  const source = planClientEntries(root, 'app').files['.pledge/gen/client/routes/full.tsx'];
  expect(source.indexOf('app/layout"')).toBeGreaterThan(-1);
  expect(source.indexOf('app/layout"')).toBeLessThan(source.indexOf('app/full/page"'));
});

it('the asset table links the built styles, and the islands do not add theirs again', () => {
  const entry = (file: string, css: string[]) => ({ kind: 'island', file, integrity: 'sha384-js', bytes: 1, gzip: 1, brotli: 1, imports: [], css });
  const manifest = {
    entries: { runtime: entry('client/runtime.js', []), 'island:Box': entry('client/box.js', ['client/box.css']) },
    routes: [{ path: '/', entries: ['runtime', 'island:Box'], preload: [], client_assets: [{ file: 'client/box.css', integrity: 'sha384-box' }] }],
  } as unknown as ManifestV3;
  const table = routeAssetsFromManifest(manifest, { pages: [{ pageFile: 'app/page.tsx', path: '/', hydration: 'islands', entries: ['runtime', 'island:Box'] }] }, {
    pages: { 'app/page.tsx': ['styles:l', 'styles:p'] },
    documents: { 'app/not-found.tsx': ['styles:l'] },
    css: { 'styles:l': ['client/l.css'], 'styles:p': ['client/p.css', 'client/l.css'] },
    integrity: { 'client/l.css': 'sha384-l', 'client/p.css': 'sha384-p' },
  });
  expect(table.pages['app/page.tsx'].styles).toEqual([{ url: '/__pledge__/client/l.css', integrity: 'sha384-l' }, { url: '/__pledge__/client/p.css', integrity: 'sha384-p' }]);
  expect(table.documents!['app/not-found.tsx']).toMatchObject({ scripts: [], styles: [{ url: '/__pledge__/client/l.css' }] });
  expect(table.integrity['/__pledge__/client/p.css']).toBe('sha384-p');
});
