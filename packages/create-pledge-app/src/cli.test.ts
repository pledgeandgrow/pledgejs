import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import {
  TEMPLATES,
  TEMPLATE_INFO,
  HELP_TEXT,
  parseArgs,
  createApp,
  scaffold,
  registryBase,
  resolveLatestVersions,
  generateDevEnv,
  generateEnvExample,
  generateReadme,
  TEMPLATE_ENV,
  generatePackageJson,
  detectPackageManager,
  runScript,
  nodeSupportsSqlite,
} from './index';

const parse = (...args: string[]) => parseArgs(['node', 'create-pledge-app', ...args]);

describe('create-pledge-app CLI flags', () => {
  it('reads --help, --version, --yes, --no-git and the --use-<pm> flags', () => {
    expect(parse('-h').help).toBe(true);
    expect(parse('--version').version).toBe(true);
    expect(parse('app', '-y')).toMatchObject({ name: 'app', yes: true });
    expect(parse('--no-git').initGit).toBe(false);
    for (const pm of ['pnpm', 'npm', 'yarn', 'bun'] as const) {
      expect(parse(`--use-${pm}`).packageManager).toBe(pm);
    }
  });

  it('refuses unknown options instead of taking the next word as the project name', () => {
    expect(() => parse('--tempalte', 'blog')).toThrow(/Unknown option "--tempalte"/);
    expect(() => parse('--use-deno')).toThrow(/Unknown option/);
  });

  it('refuses a second project directory', () => {
    expect(() => parse('one', 'two')).toThrow(/Only one project directory/);
  });

  it('accepts "." for the current directory', () => {
    expect(parse('.').name).toBe('.');
  });

  it('lists every template in --help and in the package README', () => {
    const readme = readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
    for (const t of TEMPLATES) {
      expect(HELP_TEXT).toContain(`  ${t} `);
      expect(readme).toContain(`**${t}**`);
      expect(TEMPLATE_INFO[t].description.length).toBeGreaterThan(10);
    }
  });

  it('runScript uses each package manager\'s own syntax', () => {
    expect(runScript('pnpm', 'dev')).toBe('pnpm dev');
    expect(runScript('yarn', 'dev')).toBe('yarn dev');
    expect(runScript('npm', 'dev')).toBe('npm run dev');
    expect(runScript('bun', 'dev')).toBe('bun run dev');
  });

  it('detects the package manager that ran it from the user agent', () => {
    expect(detectPackageManager('pnpm/11.13.1 npm/? node/v24.10.0 win32 x64')).toBe('pnpm');
    expect(detectPackageManager('yarn/4.6.0 npm/? node/v22.0.0 linux x64')).toBe('yarn');
    expect(detectPackageManager('bun/1.2.0 npm/? node/v22.0.0 darwin arm64')).toBe('bun');
  });

  it('knows which Node versions have node:sqlite without a flag', () => {
    expect(nodeSupportsSqlite('20.18.0')).toBe(false);
    expect(nodeSupportsSqlite('22.12.0')).toBe(false);
    expect(nodeSupportsSqlite('22.13.0')).toBe(true);
    expect(nodeSupportsSqlite('24.10.0')).toBe(true);
  });
});

describe('createApp error and help output', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('prints help and returns without prompting', async () => {
    const exit = vi.spyOn(process, 'exit');
    await createApp(['node', 'create-pledge-app', '--help']);
    expect(console.log).toHaveBeenCalledWith(HELP_TEXT);
    expect(exit).not.toHaveBeenCalled();
  });

  it('prints a bad flag as one line, without a stack trace, and exits 1', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createApp(['node', 'create-pledge-app', '--template', 'nope']);
    expect(exit).toHaveBeenCalledWith(1);
    const printed = error.mock.calls.flat().join('\n');
    expect(printed).toMatch(/Unknown template "nope"/);
    expect(printed).not.toMatch(/\n\s+at /);
  });
});

describe('registry lookup', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the package manager\'s configured registry when it is an http(s) URL', () => {
    expect(registryBase({})).toBe('https://registry.npmjs.org/');
    expect(registryBase({ npm_config_registry: 'https://npm.corp.example/repo' })).toBe('https://npm.corp.example/repo/');
    expect(registryBase({ npm_config_registry: 'file:///etc/passwd' })).toBe('https://registry.npmjs.org/');
    expect(registryBase({ npm_config_registry: 'not a url' })).toBe('https://registry.npmjs.org/');
  });

  it('takes the pledgepack range pledgestack itself declares, so both use one binary', async () => {
    const fetchMock = vi.fn(async (url: URL) => ({
      ok: true,
      json: async () => (String(url).includes('/pledgestack/')
        ? { version: '0.7.1', dependencies: { pledgepack: '^0.6.0' } }
        : { version: '9.9.9' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await resolveLatestVersions()).toEqual({ pledgestack: '^0.7.1', pledgepack: '^0.6.0' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up on a registry that never answers instead of hanging', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: URL, init?: { signal?: AbortSignal }) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return Promise.reject(new Error('timeout'));
    }));
    expect(await resolveLatestVersions()).toEqual({ pledgestack: 'latest', pledgepack: 'latest' });
  });
});

describe('generated environment files', () => {
  it('documents every variable in .env.example and only for templates that read some', () => {
    expect(generateEnvExample('default')).toBeNull();
    const ex = generateEnvExample('portal')!;
    for (const v of ['DOWNLOAD_URL_SECRET=', 'PUBLIC_URL=', 'UPLOAD_DIR=', 'SQLITE_PATH=']) expect(ex).toContain(`\n# ${v}\n`);
  });

  it('sets nothing to an empty value: a copy of .env.example would hide the real one in .env', () => {
    for (const t of TEMPLATES) {
      const set = Object.entries(parseEnv(generateEnvExample(t) ?? ''));
      expect(set).toEqual(TEMPLATE_ENV[t].flatMap((v) => (v.value ? [[v.name, v.value]] : [])));
    }
  });

  it('generates distinct 64-hex dev secrets the starters accept (32+ characters)', () => {
    for (const t of ['saas', 'ecommerce', 'portal'] as const) {
      const env = generateDevEnv(t)!;
      const values = env.split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => l.split('=')[1]);
      expect(values.length).toBeGreaterThan(0);
      // Everything but the settings a starter needs as they are is a secret.
      const fixed = TEMPLATE_ENV[t].flatMap((v) => v.value ?? []);
      for (const v of values.filter((v) => !fixed.includes(v))) expect(v).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(generateDevEnv('saas')).not.toBe(generateDevEnv('saas'));
    expect(generateDevEnv('blog')).toBeNull();
  });

  it('lets the portal receive the 10 MB files its page promises', () => {
    const setting = /^PLEDGE_MAX_BODY_SIZE=(\d+)$/m;
    const readme = generateReadme('a', 'portal', 'npm');
    for (const text of [generateDevEnv('portal')!, generateEnvExample('portal')!]) expect(Number(setting.exec(text)?.[1])).toBe(11 * 1024 * 1024);
    // In the list of settings, and in what to do before going live: `.env.development.local` stays at home.
    expect(readme.split('PLEDGE_MAX_BODY_SIZE=11534336')).toHaveLength(3);
  });

  it('every variable a starter reads from process.env or secretFromEnv is documented', () => {
    const templates = fileURLToPath(new URL('../templates', import.meta.url));
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? sources(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : []);
    for (const t of TEMPLATES) {
      const names = new Set<string>();
      for (const file of sources(join(templates, t))) {
        // Comments mention variables a user might add (REDIS_URL); only code counts.
        const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
        for (const m of code.matchAll(/process\.env\.([A-Z_]+)|secretFromEnv\('([A-Z_]+)'/g)) names.add(m[1] ?? m[2]);
      }
      names.delete('NODE_ENV'); // set by pledge itself
      const documented = generateEnvExample(t) ?? '';
      for (const n of names) expect(documented, `${t} reads ${n}`).toMatch(new RegExp(`^(# )?${n}=`, 'm'));
    }
  });
});

describe('scaffold output', () => {
  let cwd: string;
  let prev: string;

  beforeEach(async () => {
    prev = process.cwd();
    cwd = await mkdtemp(join(tmpdir(), 'pledge-cli-'));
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

  it('writes .env.example, dev secrets and a README for a starter that needs secrets', async () => {
    await scaffold({ name: 'shop', template: 'ecommerce', installDeps: false, packageManager: 'npm' });
    const dir = join(cwd, 'shop');
    expect(await readFile(join(dir, '.env.example'), 'utf8')).toContain('\n# PAYMENTS_WEBHOOK_SECRET=\n');
    expect(await readFile(join(dir, '.env.development.local'), 'utf8')).toMatch(/^PAYMENTS_WEBHOOK_SECRET=[0-9a-f]{64}$/m);
    const readme = await readFile(join(dir, 'README.md'), 'utf8');
    expect(readme).toContain('# shop');
    expect(readme).toContain('npm run dev');
    expect(readme).toContain('PAYMENTS_WEBHOOK_SECRET');
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    expect(pkg.engines.node).toBe('>=22.13.0');
  });

  it('writes no env files for a starter that reads none', async () => {
    await scaffold({ name: 'plain', template: 'default', installDeps: false, packageManager: 'pnpm' });
    expect(existsSync(join(cwd, 'plain', '.env.example'))).toBe(false);
    expect(existsSync(join(cwd, 'plain', '.env.development.local'))).toBe(false);
    expect(await readFile(join(cwd, 'plain', 'README.md'), 'utf8')).toContain('pnpm dev');
  });

  it('stamps security.txt with an Expires date about a year out', async () => {
    await scaffold({ name: 'sec', template: 'blog', installDeps: false, packageManager: 'pnpm' });
    const txt = await readFile(join(cwd, 'sec', 'public', '.well-known', 'security.txt'), 'utf8');
    const expires = Date.parse(txt.match(/^Expires: (.*)$/m)![1]);
    const days = (expires - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(360);
    expect(days).toBeLessThan(370);
  });

  it('scaffolds into "." when the directory is empty apart from harmless files', async () => {
    const dir = join(cwd, 'My Site');
    await mkdir(join(dir, '.git'), { recursive: true });
    await writeFile(join(dir, 'LICENSE'), 'MIT');
    process.chdir(dir);
    await scaffold({ name: '.', template: 'default', installDeps: false, packageManager: 'pnpm' });
    expect(existsSync(join(dir, 'app', 'page.tsx'))).toBe(true);
    expect(JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')).name).toBe('my-site');
    expect(await readFile(join(dir, 'LICENSE'), 'utf8')).toBe('MIT');
  });

  it('refuses "." in a directory that already has a project', async () => {
    await writeFile(join(cwd, 'package.json'), '{}');
    await expect(scaffold({ name: '.', template: 'default', installDeps: false, packageManager: 'pnpm' }))
      .rejects.toThrow(/not empty:[\s\S]*package\.json/);
  });

  it('marks pledgepack and esbuild as trusted for bun installs only', () => {
    const v = { pledgestack: '^1.0.0', pledgepack: '^1.0.0' };
    expect(generatePackageJson('a', v, 'default', 'bun').trustedDependencies).toEqual(['esbuild', 'pledgepack']);
    expect('trustedDependencies' in generatePackageJson('a', v, 'default', 'pnpm')).toBe(false);
  });

  it('initialises a git repository when asked', async () => {
    try {
      execFileSync('git', ['--version'], { stdio: 'ignore' });
    } catch {
      return; // git not installed on this machine
    }
    await scaffold({ name: 'repo', template: 'default', installDeps: false, packageManager: 'pnpm', initGit: true });
    expect(existsSync(join(cwd, 'repo', '.git'))).toBe(true);
  });
});
