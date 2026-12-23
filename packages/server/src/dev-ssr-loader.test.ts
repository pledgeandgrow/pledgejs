/**
 * ROADMAP-2 goals 113/116: dev SSR loads a page's whole local import graph
 * (extensionless relative imports, index files, CSS and asset imports) and
 * reloads it after a change. Runs the hooks in a child Node process, as
 * `pledge dev` does.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEV_SSR_HOOKS_SOURCE, devAliases, devSsrModuleUrl } from './dev-ssr-loader';

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'pledge-ssr-loader-'));
  mkdirSync(join(root, 'app', 'components', 'ui'), { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), [
    "import './globals.css';",
    "import 'look/css';",
    "import 'look/more.css';",
    "import styles from './page.module.css';",
    "import logo from './logo.svg';",
    "import { label } from './components/label';",
    "import { Button } from './components/ui';",
    'type Props = { n: number };',
    'export function render(p: Props): string { return `${label()}|${Button()}|${styles.hero}|${logo}|${p.n}`; }',
  ].join('\n'));
  writeFileSync(join(root, 'app', 'globals.css'), 'body { color: red }');
  mkdirSync(join(root, 'node_modules', 'look'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'look', 'package.json'), '{"name":"look","exports":{"./css":"./look.css","./more.css":"./look.css"}}');
  writeFileSync(join(root, 'node_modules', 'look', 'look.css'), 'b { color: red }');
  writeFileSync(join(root, 'app', 'page.module.css'), '.hero { color: red }');
  writeFileSync(join(root, 'app', 'logo.svg'), '<svg/>');
  writeFileSync(join(root, 'app', 'components', 'label.ts'), "export const label = (): string => 'v1';");
  writeFileSync(join(root, 'app', 'components', 'ui', 'index.tsx'), "export function Button(): string { return 'btn'; }");
  writeFileSync(join(root, 'hooks.mjs'), DEV_SSR_HOOKS_SOURCE);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('dev SSR module hooks', () => {
  it('loads the local graph, stubs assets, and reloads it per generation', () => {
    const esbuildUrl = pathToFileURL(createRequire(import.meta.url).resolve('esbuild')).href;
    const page = join(root, 'app', 'page.tsx');
    const labelFile = join(root, 'app', 'components', 'label.ts');
    const script = `
      import { register } from 'node:module';
      import { writeFileSync } from 'node:fs';
      register(${JSON.stringify(pathToFileURL(join(root, 'hooks.mjs')).href)}, { data: { root: ${JSON.stringify(pathToFileURL(root + '/').href)}, esbuildUrl: ${JSON.stringify(esbuildUrl)} } });
      const a = await import(${JSON.stringify(pathToFileURL(page).href)} + '?v=0');
      const again = await import(${JSON.stringify(pathToFileURL(page).href)} + '?v=0');
      writeFileSync(${JSON.stringify(labelFile)}, "export const label = (): string => 'v2';");
      const b = await import(${JSON.stringify(pathToFileURL(page).href)} + '?v=1');
      console.log(JSON.stringify([a.render({ n: 1 }), a === again, b.render({ n: 2 })]));
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8' });
    const [first, same, second] = JSON.parse(out.trim().split('\n').pop()!);
    expect(first).toBe('v1|btn|hero||1');
    expect(same).toBe(true);
    expect(second).toBe('v2|btn|hero||2');
  });

  // macOS: tmpdir() is /var/…, a symlink to /private/var/…, and Node imports
  // a file: URL from its real path. A project reached through a symlink (a
  // junction on Windows) must still count as local.
  it('finds aliased imports, from the config and from tsconfig paths', () => {
    mkdirSync(join(root, 'components'), { recursive: true });
    mkdirSync(join(root, 'my lib'), { recursive: true });
    writeFileSync(join(root, 'components', 'Card.tsx'), "export const card = (): string => 'card';");
    writeFileSync(join(root, 'my lib', 'index.ts'), "export const lib = (): string => 'lib';");
    writeFileSync(join(root, 'my lib', 'a b.ts'), "export const spaced = (): string => 'spaced';");
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: { '~lib': ['./my lib'], '~lib/*': ['./my lib/*'] } } }));
    writeFileSync(join(root, 'app', 'alias.ts'), [
      "import { card } from '@/components/Card';",
      "import { lib } from '~lib';",
      "import { spaced } from '~lib/a b';",
      'export const all: string = [card(), lib(), spaced()].join();',
      "export const missing: Promise<string> = import('@/components/None').then(() => 'found', (e: { code: string }) => e.code);",
    ].join('\n'));
    const esbuildUrl = pathToFileURL(createRequire(import.meta.url).resolve('esbuild')).href;
    const data = { root: pathToFileURL(root + '/').href, esbuildUrl, aliases: devAliases(root, { '@/components/*': 'components/*' }) };
    const script = `
      import { register } from 'node:module';
      register(${JSON.stringify(pathToFileURL(join(root, 'hooks.mjs')).href)}, { data: ${JSON.stringify(data)} });
      const m = await import(${JSON.stringify(pathToFileURL(join(root, 'app', 'alias.ts')).href)} + '?v=0');
      console.log(JSON.stringify([m.all, await m.missing]));
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8' });
    expect(JSON.parse(out.trim().split('\n').pop()!)).toEqual(['card,lib,spaced', 'ERR_MODULE_NOT_FOUND']);
  });

  it('treats a project reached through a symlinked directory as local', () => {
    const esbuildUrl = pathToFileURL(createRequire(import.meta.url).resolve('esbuild')).href;
    const link = `${root}-link`;
    symlinkSync(root, link, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      const page = join(link, 'app', 'page.tsx');
      const script = `
        import { register } from 'node:module';
        register(${JSON.stringify(pathToFileURL(join(link, 'hooks.mjs')).href)}, { data: { root: ${JSON.stringify(pathToFileURL(link + '/').href)}, esbuildUrl: ${JSON.stringify(esbuildUrl)} } });
        const a = await import(${JSON.stringify(pathToFileURL(page).href)} + '?v=0');
        console.log(JSON.stringify(a.render({ n: 3 })));
      `;
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: link, encoding: 'utf8' });
      expect(JSON.parse(out.trim().split('\n').pop()!)).toMatch(/^v\d\|btn\|hero\|\|3$/);
    } finally {
      if (process.platform === 'win32') rmdirSync(link); else unlinkSync(link);
    }
  });

  it('versions module URLs by generation', () => {
    expect(devSsrModuleUrl(join(root, 'app', 'page.tsx'))).toMatch(/page\.tsx\?v=\d+$/);
  });
});
