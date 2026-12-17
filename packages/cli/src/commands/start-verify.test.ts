import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeBuildIntegrity } from 'pledgestack-server';
import { runsStartupVerification, startupVerification } from './start';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
const quiet = { log: () => {}, error: () => {} } as unknown as Console;

function app(): string {
  const root = mkdtempSync(join(tmpdir(), 'pledge-sv-'));
  dirs.push(root);
  mkdirSync(join(root, '.pledge', 'server'), { recursive: true });
  writeFileSync(join(root, '.pledge', 'server', 'page.js'), 'export default 1');
  writeBuildIntegrity(join(root, '.pledge'), {});
  return root;
}

describe('pledge start --verify (goal 153)', () => {
  it('starts on an untouched build', () => {
    expect(startupVerification({ rootDir: app(), outDir: '.pledge', security: 'standard' }, true, quiet)).toBe(true);
  });
  it('refuses to start when one file was tampered with', () => {
    const root = app();
    writeFileSync(join(root, '.pledge', 'server', 'page.js'), 'export default 2');
    expect(startupVerification({ rootDir: root, outDir: '.pledge', security: 'standard' }, true, quiet)).toBe(false);
  });
  it('strict mode verifies without the flag when the build wrote a record', () => {
    const root = app();
    writeFileSync(join(root, '.pledge', 'server', 'page.js'), 'tampered');
    expect(startupVerification({ rootDir: root, outDir: '.pledge', security: 'strict' }, false, quiet)).toBe(false);
    expect(startupVerification({ rootDir: root, outDir: '.pledge', security: 'standard' }, false, quiet)).toBe(true);
  });
  it('--verify without a record refuses to start', () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-sv-'));
    dirs.push(root);
    expect(startupVerification({ rootDir: root, outDir: '.pledge', security: 'standard' }, true, quiet)).toBe(false);
  });
});

describe('runsStartupVerification', () => {
  it('reload workers always verify; the supervisor and a plain sandbox relaunch do not', () => {
    expect(runsStartupVerification({ sandboxed: true, worker: true, supervisor: false })).toBe(true);
    expect(runsStartupVerification({ sandboxed: false, worker: false, supervisor: true })).toBe(false);
    expect(runsStartupVerification({ sandboxed: true, worker: false, supervisor: false })).toBe(false);
    expect(runsStartupVerification({ sandboxed: false, worker: false, supervisor: false })).toBe(true);
  });
});
