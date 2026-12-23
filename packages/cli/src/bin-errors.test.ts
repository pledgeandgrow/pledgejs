/** What someone sees after a typo, from the real command. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let dir = '';
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pledge-bin-'));
  // Only bin.ts and what it needs to read the command line; commands load on demand.
  await build({
    entryPoints: [fileURLToPath(new URL('./bin.ts', import.meta.url))], outfile: join(dir, 'bin.mjs'), bundle: true, format: 'esm', platform: 'node',
    plugins: [{ name: 'only-the-command-line', setup(b) { b.onResolve({ filter: /^\.\/(renderers|commands\/|config-loader)/ }, (a) => ({ path: a.path, external: a.kind === 'dynamic-import', namespace: 'none' })); b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({ contents: '' })); } }],
  });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const pledge = (...args: string[]) => {
  const r = spawnSync(process.execPath, [join(dir, 'bin.mjs'), ...args], { encoding: 'utf8', cwd: dir });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

describe('pledge command line', () => {
  it('an unknown option: one line, a suggestion, exit code 2', () => {
    const r = pledge('build', '--relese');
    expect(r.code).toBe(2);
    expect(r.err).toContain('Unknown option --relese. Did you mean --release?');
    expect(r.err).not.toContain('at ');
    expect(pledge('dev', '--port').err).toMatch(/✖ .*port.*argument missing/i);
  });
  it('an unknown command suggests one instead of printing the whole help', () => {
    const r = pledge('biuld');
    expect(r.code).toBe(1);
    expect(r.err).toContain('Unknown command: biuld. Did you mean pledge build?');
    expect(r.out).toBe('');
  });
  it('help of one command; an option it does not use is mentioned', () => {
    expect(pledge('seo', '--help').out).toContain('Usage: pledge seo [options]');
    expect(pledge('clean', '--port', '1').err).toContain('pledge clean does not use --port');
  });
});
