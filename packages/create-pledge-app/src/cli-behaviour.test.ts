import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TEMPLATES, createApp, didYouMean, enclosingPnpmWorkspace, fsErrorMessage, generateGitignore, generatePackageJson, generateReadme, generateTsConfig,
  mergeGitignore, parseArgs, plannedFiles, recoverNpmOptions, scaffold, targetProblem, validateProjectName, verifyTemplateIntegrity,
} from './index';
import { generateAgentsMd, readmeGuide } from './guides';
import { addCommand, generateAuth } from '../../cli/src/commands/add';

const real = vi.hoisted(() => ({ cpSync: undefined as unknown as typeof fs.cpSync, failCopy: false }));
vi.mock('node:fs', async (load) => {
  const actual = await load<typeof fs>();
  real.cpSync = actual.cpSync;
  const cpSync: typeof actual.cpSync = (from, to, opts) => {
    if (!real.failCopy) return actual.cpSync(from, to, opts);
    actual.writeFileSync(join(String(to), 'half-copied'), '');
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  };
  return { ...actual, cpSync, default: { ...actual, cpSync } };
});

const parse = (...args: string[]) => parseArgs(['node', 'create-pledge-app', ...args]);
const base = { template: 'default', installDeps: false, packageManager: 'npm' } as const;

let cwd: string;
let prev: string;
let out: string[];
const printed = () => out.join('\n');

beforeEach(() => {
  prev = process.cwd();
  cwd = mkdtempSync(join(tmpdir(), 'pledge-cli-'));
  process.chdir(cwd);
  out = [];
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a) => { out.push(a.join(' ')); });
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
});
afterEach(() => {
  process.chdir(prev);
  process.exitCode = undefined;
  real.failCopy = false;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** Runs the command; the exit code it ends with. */
async function run(...args: string[]): Promise<number> {
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  await createApp(['node', 'create-pledge-app', ...args]);
  return (exit.mock.calls[0]?.[0] as number | undefined) ?? Number(process.exitCode ?? 0);
}

/** Puts a program called `name` first in the PATH: one that runs this JavaScript. */
function fakeTool(name: string, js: string): void {
  const dir = join(cwd, 'bin');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.cjs`), js);
  writeFileSync(join(dir, `${name}.cmd`), `@"${process.execPath}" "%~dp0${name}.cjs" %*\r\n`);
  writeFileSync(join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${join(dir, `${name}.cjs`)}" "$@"\n`);
  chmodSync(join(dir, name), 0o755);
  vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH}`);
}

describe('typos and missing values', () => {
  it('suggests the starter or option that was meant', () => {
    expect(() => parse('--template', 'dashbord')).toThrow(/Did you mean "dashboard"\?/);
    expect(() => parse('--template', 'shop')).toThrow(/Did you mean "ecommerce"\?/);
    expect(() => parse('--tempalte=blog')).toThrow(/Did you mean "--template"\?/);
    expect(didYouMean('xylophone', TEMPLATES)).toBe('');
  });

  it('says that --template needs a name', () => {
    expect(() => parse('app', '--template')).toThrow(/--template needs a name/);
    expect(() => parse('app', '-t', '--yes')).toThrow(/-t needs a name/);
  });
});

describe('options npm keeps for itself (npm create pledge-app my-app --template blog)', () => {
  const npm = { npm_config_user_agent: 'npm/11.0.0 node/v24.0.0 win32 x64' };
  it('reads them back from the environment', () => {
    expect(recoverNpmOptions(['my-app', 'blog'], { ...npm, npm_config_template: 'true' })).toEqual(['my-app', '--template=blog']);
    expect(recoverNpmOptions(['my-app'], { ...npm, npm_config_template: 'blog' })).toEqual(['my-app', '--template=blog']);
    expect(recoverNpmOptions(['my-app'], { ...npm, npm_config_install: '', npm_config_git: '', npm_config_use_pnpm: 'true' }))
      .toEqual(['my-app', '--no-install', '--no-git', '--use-pnpm']);
  });

  it('leaves the arguments alone when they came through, and with other package managers', () => {
    const args = ['my-app', '--template', 'blog'];
    expect(recoverNpmOptions(args, { ...npm, npm_config_template: 'api' })).toEqual(args);
    expect(recoverNpmOptions(['my-app'], { npm_config_user_agent: 'pnpm/11.0.0', npm_config_template: 'blog' })).toEqual(['my-app']);
  });

  it('makes the starter that was asked for, and says how to write it', async () => {
    vi.stubEnv('npm_config_user_agent', npm.npm_config_user_agent);
    vi.stubEnv('npm_config_template', 'true');
    vi.stubEnv('npm_config_install', '');
    vi.stubEnv('npm_config_git', '');
    expect(await run('my-app', 'blog')).toBe(0);
    expect(existsSync(join(cwd, 'my-app/app/posts.ts'))).toBe(true);
    expect(printed()).toContain('npm needs "--" before options');
  });
});

describe('looking before creating', () => {
  it('--list names every starter and creates nothing', async () => {
    expect(await run('--list')).toBe(0);
    for (const t of TEMPLATES) expect(printed()).toMatch(new RegExp(`^${t} `, 'm'));
    expect(readdirSync(cwd)).toEqual([]);
  });

  it('--dry-run lists exactly the files that would be written', async () => {
    expect(await run('shop', '--template', 'ecommerce', '--use-npm', '--dry-run')).toBe(0);
    expect(readdirSync(cwd)).toEqual([]);
    const planned = plannedFiles({ name: 'shop', template: 'ecommerce', packageManager: 'npm' });
    expect(printed()).toContain('  app/lib/payments.ts');
    await scaffold({ ...base, name: 'shop', template: 'ecommerce' });
    const files = (dir: string, at = ''): string[] => readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(dir, `${at}${e.name}/`) : [`${at}${e.name}`]));
    expect(files(join(cwd, 'shop')).sort()).toEqual(planned);
  });
});

describe('names and folders', () => {
  it('refuses a folder that is in use before anything else happens', async () => {
    mkdirSync(join(cwd, 'app'));
    writeFileSync(join(cwd, 'app/index.js'), '');
    expect(targetProblem('app')).toMatch(/not empty[\s\S]*index\.js/);
    expect(await run('app', '--template', 'blog')).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
    writeFileSync(join(cwd, 'file'), '');
    expect(targetProblem('file')).toMatch(/is not a directory/);
  });

  it('refuses names no system can use', () => {
    for (const name of ['con.app', 'NUL.txt', 'node_modules']) expect(validateProjectName(name), name).not.toBeNull();
    expect(validateProjectName('console')).toBeNull();
  });

  it('never names the app like a package it depends on: installing would fail', () => {
    const v = { pledgestack: '^1.0.0', pledgepack: '^1.0.0' };
    expect(generatePackageJson('react', v).name).toBe('react-app');
    expect(generatePackageJson('pledgestack', v).name).toBe('pledgestack-app');
    expect(generatePackageJson('my-react', v).name).toBe('my-react');
  });

  it('starts in a repository made on GitHub: keeps its README and completes its .gitignore', async () => {
    mkdirSync(join(cwd, '.git'));
    writeFileSync(join(cwd, 'README.md'), '# Mine\n');
    writeFileSync(join(cwd, '.gitignore'), 'logs\nnode_modules\n');
    await scaffold({ ...base, name: '.' });
    expect(readFileSync(join(cwd, 'README.md'), 'utf8')).toBe('# Mine\n');
    expect(readFileSync(join(cwd, 'STARTER.md'), 'utf8')).toContain('## Where things are');
    expect(printed()).toContain('STARTER.md says');
    const ignore = readFileSync(join(cwd, '.gitignore'), 'utf8').split('\n');
    expect(ignore.slice(0, 2)).toEqual(['logs', 'node_modules']);
    for (const line of generateGitignore().split('\n').filter((l) => l && !l.startsWith('#'))) expect(ignore).toContain(line);
    expect(ignore.filter((l) => l === 'node_modules')).toHaveLength(1);
    expect(mergeGitignore(generateGitignore(), generateGitignore())).toBe(generateGitignore());
  });
});

describe('when something goes wrong', () => {
  it('names a full disk in plain words and removes only what it made', async () => {
    real.failCopy = true;
    expect(await run('new', '--yes', '--no-install')).toBe(1);
    expect(existsSync(join(cwd, 'new'))).toBe(false);
    expect(printed()).toContain('the disk is full');
    expect(printed()).not.toMatch(/\n\s+at /);

    writeFileSync(join(cwd, 'LICENSE'), 'MIT');
    writeFileSync(join(cwd, '.gitignore'), 'logs\n');
    expect(await run('.', '--yes', '--no-install')).toBe(1);
    expect(readdirSync(cwd).sort()).toEqual(['.gitignore', 'LICENSE']);
    expect(readFileSync(join(cwd, '.gitignore'), 'utf8')).toBe('logs\n');
  });

  it('explains the usual file-system errors and leaves real bugs alone', () => {
    expect(fsErrorMessage(Object.assign(new Error(), { code: 'EACCES', path: '/srv/app' }))).toMatch(/do not have permission.*\/srv\/app/);
    expect(fsErrorMessage(new TypeError('x is undefined'))).toBeNull();
  });

  it('warns when the versions could not be looked up', async () => {
    await scaffold({ ...base, name: 'offline' });
    expect(printed()).toMatch(/Could not read the current versions from registry\.npmjs\.org/);
  });

  it('refuses a package manager that is not installed before creating anything', async () => {
    vi.stubEnv('PATH', '');
    vi.stubEnv('Path', '');
    expect(await run('app', '--use-yarn', '--install', '--yes')).toBe(1);
    expect(printed()).toContain('yarn is not installed');
    expect(existsSync(join(cwd, 'app'))).toBe(false);
  });

  it('exits 1 when the install fails, keeps the app and says how to go on', async () => {
    fakeTool('npm', 'process.exit(process.argv[2] === "--version" ? 0 : 3)');
    expect(await run('app', '--use-npm', '--yes', '--no-git')).toBe(1);
    expect(existsSync(join(cwd, 'app/app/page.tsx'))).toBe(true);
    expect(printed()).toMatch(/Installing dependencies failed/);
    expect(printed()).toMatch(/Next steps:[\s\S]*npm install/);
    expect(printed()).not.toContain('Success!');
  });

  it('Ctrl+C during the install leaves a complete app and says so', async () => {
    fakeTool('npm', 'if (process.argv[2] !== "--version") setTimeout(() => process.exit(1), 400)');
    const running = run('app', '--use-npm', '--yes');
    // The terminal signals the package manager and this process alike.
    const wait = setInterval(() => { if (printed().includes('Installing dependencies')) { clearInterval(wait); setTimeout(() => process.emit('SIGINT'), 100); } }, 20);
    expect(await running).toBe(130);
    expect(printed()).toContain('Installing was stopped. The app itself is complete.');
    expect(existsSync(join(cwd, 'app/package.json'))).toBe(true);
    expect(process.listenerCount('SIGINT')).toBeLessThan(5);
  });

  it('notices a file missing from the package', () => {
    const dir = join(cwd, 'templates');
    mkdirSync(join(dir, 'one'), { recursive: true });
    writeFileSync(join(dir, '.integrity.json'), JSON.stringify({ files: { 'one/app/page.tsx': 'abc' } }));
    expect(() => verifyTemplateIntegrity(join(dir, 'one'))).toThrow(/app\/page\.tsx \(missing\)/);
  });
});

describe('the strict build check', () => {
  it('fails when a build lists no routes', async () => {
    const { budgetProblems } = await import('../../../scripts/starters-build.mjs' as string) as { budgetProblems(m: unknown): { problems: string[] } };
    for (const manifest of [{}, { routes: [] }]) expect(budgetProblems(manifest).problems).toEqual(['the manifest lists no routes']);
    expect(budgetProblems({ routes: [{ path: '/', js_bytes: 0 }] }).problems).toEqual([]);
  });
});

describe('what the new app holds', () => {
  it('scripts to check types and to test, and a test to run', async () => {
    for (const template of TEMPLATES) {
      const pkg = generatePackageJson('a', { pledgestack: '^1.0.0', pledgepack: '^1.0.0' }, template) as { scripts: Record<string, string> };
      expect(pkg.scripts).toMatchObject({ typecheck: 'pledge typecheck', lint: 'eslint .', test: 'node --test tests/app.test.mjs' });
      expect(plannedFiles({ name: 'a', template }), template).toContain('tests/app.test.mjs');
    }
  });

  it('a README and an AGENTS.md that name only files the starter has', () => {
    for (const template of TEMPLATES) {
      // The steps to real sign-in also name what `pledge add auth` and the reader add.
      const files = [...plannedFiles({ name: 'a', template, packageManager: 'npm' }), 'app/AccountBar.tsx', ...generateAuth().map((f) => f.path)];
      const texts = [generateReadme('a', template, 'npm'), generateAgentsMd(template, (s) => `npm run ${s}`)];
      for (const [, path] of texts.join('\n').matchAll(/`((?:app|public|tests)\/[\w./[\]-]+)`/g)) {
        if (path === 'app/api/' || path.includes('<')) continue;
        expect(files.some((f) => f === path || f.startsWith(path.endsWith('/') ? path : `${path}/`)), `${template}: ${path}`).toBe(true);
      }
      expect(readmeGuide(template).join('\n')).toContain('## Before you go live');
    }
  });

  it('room for `pledge add auth`, with the roles its README names', async () => {
    const starters = TEMPLATES.filter((t) => readmeGuide(t).includes('## Real sign-in'));
    expect(starters).toEqual(expect.arrayContaining(['saas', 'dashboard', 'ecommerce', 'portal', 'admin']));
    for (const template of starters) {
      const files = plannedFiles({ name: template, template, packageManager: 'npm' });
      await scaffold({ ...base, name: template, template });
      const root = join(cwd, template);
      const roles = /npx pledge add auth (.+)/.exec(readFileSync(join(root, 'README.md'), 'utf8'))![1].split(' ');
      const before = new Map(files.map((f) => [f, readFileSync(join(root, f), 'utf8')]));
      expect(addCommand(['auth', ...roles], { cwd: root }), template).toBe(0);
      for (const { path } of generateAuth({ roles }).filter((f) => !f.path.startsWith('migrations/'))) expect(existsSync(join(root, path)), `${template}: ${path}`).toBe(true);
      // Only a placeholder made for it changes, and the README names that file.
      const changed = [...before].filter(([file, text]) => readFileSync(join(root, file), 'utf8') !== text).map(([file]) => file);
      expect(changed, template).toEqual([...before].filter(([, text]) => text.startsWith('// pledge:stub')).map(([file]) => file));
      for (const file of changed) expect(before.get('README.md'), template).toContain(`it replaces only \`${file}\``);
      // Each table is made once, and every migration has a number of its own.
      const migrations = readdirSync(join(root, 'migrations'));
      expect(new Set(migrations.map((f) => f.slice(0, 4))).size).toBe(migrations.length);
      const tables = migrations.flatMap((f) => [...readFileSync(join(root, 'migrations', f), 'utf8').matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)"/g)].map((m) => m[1]));
      expect(new Set(tables).size, template).toBe(tables.length);
      expect(tables).toContain('users');
    }
  });

  it('a .gitignore for databases, uploads and production secrets', () => {
    const lines = generateGitignore().split('\n');
    for (const l of ['*.sqlite', '*.db', '/uploads/', '.env.production']) expect(lines).toContain(l);
  });

  it('a tsconfig that never writes JavaScript next to the sources', () => {
    expect(generateTsConfig('default').compilerOptions).toMatchObject({ noEmit: true, allowImportingTsExtensions: true });
  });

  it('pnpm-workspace.yaml for pnpm alone, and none inside another workspace', async () => {
    expect(plannedFiles({ name: 'a', template: 'default', packageManager: 'npm' })).not.toContain('pnpm-workspace.yaml');
    expect(plannedFiles({ name: 'a', template: 'default', packageManager: 'pnpm' })).toContain('pnpm-workspace.yaml');
    writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'packages: []\n');
    expect(enclosingPnpmWorkspace(join(process.cwd(), 'a'))).toBe(process.cwd());
    await scaffold({ ...base, name: 'a', packageManager: 'pnpm' });
    expect(existsSync(join(cwd, 'a/pnpm-workspace.yaml'))).toBe(false);
    expect(printed()).toContain('inside the pnpm workspace');
  });

  it('a git repository, and an honest word when git could not commit', async () => {
    try {
      execFileSync('git', ['--version'], { stdio: 'ignore' });
    } catch {
      return; // git not installed on this machine
    }
    for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: join(cwd, 'none'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@example.com' })) vi.stubEnv(k, v);
    await scaffold({ ...base, name: 'yes', initGit: true });
    expect(printed()).toContain('with a first commit');
    // Unset, not empty: outside Windows git takes an empty address for an address.
    for (const k of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL', 'EMAIL']) vi.stubEnv(k, undefined);
    writeFileSync(join(cwd, 'none'), '[user]\n\tuseConfigOnly = true\n');
    await scaffold({ ...base, name: 'no', initGit: true });
    expect(printed()).toContain('git could not commit');
  });
});
