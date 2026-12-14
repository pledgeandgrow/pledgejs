import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Linter } from 'eslint';

/**
 * SECURITY-100 C-30 — auth package boundary lint. Loads the repo's real
 * eslint.config.mjs and proves its auth-scoped no-restricted-syntax block
 * fires on non-literal import()/require() and eval/new Function, stays
 * quiet on literal driver imports, and that packages/auth/src is clean.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const authSrc = join(repoRoot, 'packages', 'auth', 'src');

let configPromise: Promise<Linter.Config[]> | undefined;

/**
 * Loads the repo's eslint.config.mjs verbatim except for its plugin import:
 * the config pulls the plugin's built dist, but tests run from source, so
 * the source plugin (identical rules) is substituted. Bare specifiers are
 * pinned to the repo's node_modules so the copy can live in a temp dir.
 */
function loadConfig(): Promise<Linter.Config[]> {
  configPromise ??= (async () => {
    const plugin = (await import('./index')).default;
    (globalThis as Record<string, unknown>).__pledgeLintProbePlugin = plugin;
    const req = createRequire(join(repoRoot, 'package.json'));
    let src = readFileSync(join(repoRoot, 'eslint.config.mjs'), 'utf-8');
    const pluginImport = "import pledgePlugin from './packages/eslint-plugin-pledge/dist/index.js';";
    expect(src).toContain(pluginImport);
    src = src.replace(pluginImport, 'const pledgePlugin = globalThis.__pledgeLintProbePlugin;');
    src = src.replace(/from '([^'.][^']*)'/g, (_m, spec: string) => `from '${pathToFileURL(req.resolve(spec)).href}'`);
    const dir = mkdtempSync(join(tmpdir(), 'pledge-lint-probe-'));
    const file = join(dir, 'eslint.config.mjs');
    writeFileSync(file, src);
    try {
      const mod = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as { default: Linter.Config[] };
      return mod.default;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  })();
  return configPromise;
}

async function c30Messages(code: string, relFile: string): Promise<string[]> {
  const linter = new Linter({ cwd: repoRoot });
  const messages = linter.verify(code, await loadConfig(), { filename: join(repoRoot, relFile) });
  const fatal = messages.filter((m) => m.fatal);
  expect(fatal).toEqual([]);
  return messages.filter((m) => m.ruleId === 'no-restricted-syntax' && /C-30/.test(m.message)).map((m) => m.message);
}

describe('SECURITY-100 #30: auth package boundary lint', () => {
  it('flags a non-literal dynamic import() specifier in packages/auth/src', async () => {
    const msgs = await c30Messages(
      'export async function load(name: string) { return import(name); }\n',
      'packages/auth/src/__probe__.ts',
    );
    expect(msgs.some((m) => /dynamically import\(\) non-literal/.test(m))).toBe(true);
  });

  it('flags template-literal and concatenated specifiers too', async () => {
    const msgs = await c30Messages(
      'export async function a(d: string) { return import(`./drivers/${d}`); }\n' +
        "export async function b(d: string) { return import('./drivers/' + d); }\n",
      'packages/auth/src/__probe__.ts',
    );
    expect(msgs.filter((m) => /import\(\) non-literal/.test(m))).toHaveLength(2);
  });

  it('flags non-literal require() and eval/new Function', async () => {
    const msgs = await c30Messages(
      'export function r(n: string) { return require(n); }\n' +
        "export function e(s: string) { return eval(s) ?? new Function('return 1'); }\n",
      'packages/auth/src/__probe__.ts',
    );
    expect(msgs.some((m) => /require\(\) non-literal/.test(m))).toBe(true);
    expect(msgs.some((m) => /eval\(\)\/new Function/.test(m))).toBe(true);
  });

  it('allows literal driver imports (the session-factory pattern)', async () => {
    const msgs = await c30Messages(
      "export async function load(r: boolean) { return r ? await import('ioredis') : await import('redis'); }\n",
      'packages/auth/src/__probe__.ts',
    );
    expect(msgs).toEqual([]);
  });

  it('is scoped to auth — the same code outside packages/auth is not flagged by the C-30 block', async () => {
    const msgs = await c30Messages(
      'export async function load(name: string) { return import(name); }\n',
      'packages/state/src/__probe__.ts',
    );
    expect(msgs).toEqual([]);
  });

  it('every file in packages/auth/src currently passes the boundary rule', async () => {
    const files = readdirSync(authSrc).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
    expect(files.length).toBeGreaterThan(10);
    const violations: string[] = [];
    for (const f of files) {
      const msgs = await c30Messages(readFileSync(join(authSrc, f), 'utf-8'), `packages/auth/src/${f}`);
      for (const m of msgs) violations.push(`${f}: ${m}`);
    }
    expect(violations).toEqual([]);
  });
});
