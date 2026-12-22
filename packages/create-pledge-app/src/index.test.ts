import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TEMPLATES,
  FRAMEWORKS,
  parseArgs,
  scaffold,
  generatePackageJson,
  generateTsConfig,
  generateGitignore,
  sanitizeTerminal,
  verifyTemplateIntegrity,
} from './index';

const versions = { pledgestack: '^0.2.0', pledgepack: '^0.4.2' };

describe('create-pledge-app parseArgs', () => {
  const parse = (...args: string[]) => parseArgs(['node', 'create-pledge-app', ...args]);

  it('reads the project name, template and framework (long, short and = forms)', () => {
    expect(parse('my-app', '--template', 'blog', '--framework', 'react')).toMatchObject({ name: 'my-app', template: 'blog', framework: 'react' });
    expect(parse('-t', 'api', '-f', 'react')).toMatchObject({ template: 'api', framework: 'react' });
    expect(parse('--template=saas', '--framework=react')).toMatchObject({ template: 'saas', framework: 'react' });
  });

  it('rejects the removed vue/solid/svelte frameworks and the pledge template with a migration message', () => {
    for (const fw of ['vue', 'solid', 'svelte']) {
      expect(() => parse('app', '--framework', fw)).toThrow(/React apps only/);
      expect(() => parse('app', `--framework=${fw}`)).toThrow(/React apps only/);
    }
    expect(() => parse('app', '--template', 'pledge')).toThrow(/\.psx/);
  });

  it('rejects unknown templates/frameworks with the valid choices instead of accepting arbitrary strings', () => {
    expect(() => parse('app', '--template', '../../etc')).toThrow(/Unknown template "..\/..\/etc".*default, blog/);
    expect(() => parse('app', '--template')).toThrow(/Unknown template/);
    expect(() => parse('app', '--framework', 'angular')).toThrow(/React apps only/);
  });

  it('handles --install / --no-install', () => {
    expect(parse('--install').installDeps).toBe(true);
    expect(parse('--no-install').installDeps).toBe(false);
    expect(parse('x').installDeps).toBeUndefined();
  });

  it('exposes every documented template and framework', () => {
    expect([...TEMPLATES]).toEqual(['default', 'blog', 'api', 'saas', 'portfolio', 'dashboard', 'ecommerce', 'portal', 'admin']);
    expect([...FRAMEWORKS]).toEqual(['react']);
  });
});

describe('create-pledge-app generated config', () => {
  it('react package.json depends on pledgestack (which bundles the renderers) and react 19', () => {
    const pkg = generatePackageJson('My App', versions) as any;
    expect(pkg.name).toBe('my-app');
    expect(pkg.private).toBe(true);
    expect(pkg.type).toBe('module');
    expect(pkg.scripts).toEqual({ dev: 'pledge dev', build: 'pledge build', start: 'pledge start' });
    expect(pkg.dependencies.pledgestack).toBe('^0.2.0');
    expect(pkg.dependencies.react).toMatch(/^\^19/);
    expect(pkg.devDependencies.pledgepack).toBe('^0.4.2');
    // Nothing in the generated app may depend on a workspace-only package.
    for (const v of Object.values({ ...pkg.dependencies, ...pkg.devDependencies })) {
      expect(String(v)).not.toMatch(/workspace:/);
    }
    expect(Object.keys(pkg.dependencies).some((d) => d.startsWith('pledgestack-renderer'))).toBe(false);
  });

  it('tsconfig uses the React JSX transform', () => {
    expect(generateTsConfig().compilerOptions).toMatchObject({ jsx: 'react-jsx', strict: true });
  });

  it('gitignore excludes build output and env files', () => {
    const g = generateGitignore().split('\n');
    expect(g).toEqual(expect.arrayContaining(['node_modules', '.pledge', '.env', '.env*.local']));
    // .env.example documents the variables and must stay committed.
    expect(g.some((line) => line === '.env*' || line === '.env.*')).toBe(false);
  });
});

describe('create-pledge-app scaffold', () => {
  let cwd: string;
  let prev: string;

  beforeEach(async () => {
    prev = process.cwd();
    cwd = await mkdtemp(join(tmpdir(), 'pledge-scaffold-'));
    process.chdir(cwd);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    process.chdir(prev);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  });

  it('scaffolds the default react template with generated project files', async () => {
    await scaffold({ name: 'demo', template: 'default', framework: 'react', installDeps: false });
    const dir = join(cwd, 'demo');
    expect(existsSync(join(dir, 'app', 'page.tsx'))).toBe(true);
    expect(existsSync(join(dir, 'app', 'layout.tsx'))).toBe(true);
    expect(existsSync(join(dir, 'pledge.config.ts'))).toBe(true);
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8'));
    expect(pkg.name).toBe('demo');
    // Offline registry lookup falls back to the "latest" dist-tag rather than failing.
    expect(pkg.dependencies.pledgestack).toBe('latest');
    expect(JSON.parse(await readFile(join(dir, 'tsconfig.json'), 'utf-8')).compilerOptions.jsx).toBe('react-jsx');
    expect(await readFile(join(dir, '.gitignore'), 'utf-8')).toContain('node_modules');
    expect(await readFile(join(dir, 'pnpm-workspace.yaml'), 'utf-8')).toContain('pledgepack');
  });

  it('pins to the latest published version when the registry answers', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
      ok: true,
      json: async () => ({ version: String(url).includes('pledgestack') ? '0.2.0' : '0.4.2' }),
    })));
    await scaffold({ name: 'pinned', template: 'default', framework: 'react', installDeps: false });
    const pkg = JSON.parse(await readFile(join(cwd, 'pinned', 'package.json'), 'utf-8'));
    expect(pkg.dependencies.pledgestack).toBe('^0.2.0');
    expect(pkg.devDependencies.pledgepack).toBe('^0.4.2');
  });

  it('every documented React template scaffolds a non-empty app directory', async () => {
    for (const t of TEMPLATES) {
      await scaffold({ name: `t-${t}`, template: t, framework: 'react', installDeps: false });
      expect(existsSync(join(cwd, `t-${t}`, 'app'))).toBe(true);
      expect(readdirSync(join(cwd, `t-${t}`, 'app')).length).toBeGreaterThan(0);
    }
  });

  it('refuses to overwrite an existing directory, naming the clashing files', async () => {
    await scaffold({ name: 'dup', template: 'default', framework: 'react', installDeps: false });
    await expect(scaffold({ name: 'dup', template: 'default', framework: 'react', installDeps: false }))
      .rejects.toThrow(/already exists and is not empty:[\s\S]*package\.json/);
  });
});

import { generatePackageJson as genPkg } from './index';
describe('generatePackageJson name sanitisation', () => {
  const v = { pledgestack: '^1.0.0', pledgepack: '^1.0.0' };
  it('uses only the final path segment and a valid npm name', () => {
    expect(genPkg('../apps/My App', v, 'react').name).toBe('my-app');
    expect(genPkg('C:\\work\\Cool_Site', v, 'react').name).toBe('cool_site');
    expect(genPkg('./.hidden', v, 'react').name).toBe('hidden');
  });
  it('falls back to a default when nothing valid remains', () => {
    expect(genPkg('###', v, 'react').name).toBe('my-pledge-app');
  });
});

import { validateProjectName } from './index';
describe('validateProjectName (PJ-61)', () => {
  it('accepts ordinary project names', () => {
    for (const n of ['my-app', 'app_2', 'site.v3', 'MyApp']) {
      expect(validateProjectName(n)).toBeNull();
    }
  });
  it('rejects traversal and path separators', () => {
    for (const n of ['..', '../x', 'a/b', 'a\\b', '../../etc', './x']) {
      expect(validateProjectName(n)).toBeTypeOf('string');
    }
  });
  it('rejects absolute paths and drive letters', () => {
    for (const n of ['/etc/passwd', 'C:\\x', 'c:/x', '\\\\host\\share']) {
      expect(validateProjectName(n)).toBeTypeOf('string');
    }
  });
  it('rejects empty, dotted-edge and device names', () => {
    for (const n of ['', 'trailing.', 'con', 'NUL', 'com1', 'aux']) {
      expect(validateProjectName(n)).toBeTypeOf('string');
    }
  });
  it('rejects scaffold() before touching the filesystem', async () => {
    await expect(scaffold({ name: '../../etc/evil', template: 'default', framework: 'react', installDeps: false }))
      .rejects.toThrow(/Invalid project name/);
  });
});

describe('G-69: sanitizeTerminal strips ANSI/control sequences', () => {
  it('removes escape sequences and C0/C1 controls', () => {
    expect(sanitizeTerminal('normal-name')).toBe('normal-name');
    expect(sanitizeTerminal('[2J[H forged output')).toBe('[2J[H forged output');
    expect(sanitizeTerminal('name\x07bell\x1bclear')).toBe('namebellclear');
  });
});

describe('G-63: template integrity verification', () => {
  it('passes on the shipped templates', () => {
    expect(() =>
      verifyTemplateIntegrity(fileURLToPath(new URL('../templates/default', import.meta.url))),
    ).not.toThrow();
  });

  it('throws on a tampered or unmanifested file', async () => {
    const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await import('node:fs');
    const root = mkdtempSync(join(tmpdir(), 'tpl-int-'));
    try {
      mkdirSync(join(root, 't'));
      writeFileSync(join(root, 't', 'a.txt'), 'good');
      writeFileSync(
        join(root, '.integrity.json'),
        JSON.stringify({ files: { 't/a.txt': '0'.repeat(64) } }),
      );
      expect(() => verifyTemplateIntegrity(join(root, 't'))).toThrow(/integrity/i);
      writeFileSync(join(root, 't', 'evil.txt'), 'injected');
      expect(() => verifyTemplateIntegrity(join(root, 't'))).toThrow(/integrity/i);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('templates leave Tailwind classes in charge', () => {
  // A rule outside a CSS layer beats every Tailwind utility: with
  // `*{padding:0}` in the layout, `className="p-4"` did nothing.
  const root = fileURLToPath(new URL('../templates', import.meta.url));
  const withTailwind = readdirSync(root).filter((t) => existsSync(join(root, t, 'app', 'globals.css')));

  it('covers the templates', () => expect(withTailwind.length).toBeGreaterThanOrEqual(8));

  it.each(withTailwind)('%s: element rules are in @layer base', (template) => {
    const layout = readFileSync(join(root, template, 'app', 'layout.tsx'), 'utf-8');
    const css = /<style[^>]*>\{`([\s\S]*?)`\}<\/style>/.exec(layout)?.[1] ?? '';
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1].split(',')).map((s) => s.trim());
    // `body` and `:root` hold the theme; anything else must name a class or attribute.
    expect(selectors.filter((s) => /^(?:\*|[a-z][\w-]*)(?::[\w-]+)*$/.test(s) && s !== 'body')).toEqual([]);
    expect(readFileSync(join(root, template, 'app', 'globals.css'), 'utf-8')).toContain('@layer base');
  });
});
