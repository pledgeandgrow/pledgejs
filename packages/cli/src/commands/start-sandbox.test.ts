/** ROADMAP goal 48: `pledge start --sandbox` plans the launcher or refuses. */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { OsSandboxUnavailableError } from 'pledgestack-server';
import { resolveConfig } from 'pledgestack-shared';
import { makeWritableFolders, planOsSandbox } from './start';

describe('goal 48: planOsSandbox', () => {
  it('config accepts sandbox: landlock', () => {
    expect(resolveConfig({ sandbox: 'landlock' } as never).sandbox).toBe('landlock');
  });

  it('refuses (never runs unsandboxed) on Windows/macOS', () => {
    for (const platform of ['win32', 'darwin']) {
      expect(() => planOsSandbox({ config: { rootDir: '/srv/app' }, capabilities: [], port: 3000, platform, which: () => null }))
        .toThrow(OsSandboxUnavailableError);
    }
  });

  it('makes the folders the app may write in, which the launchers want to exist, and no files', () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-writable-'));
    try {
      const [data, log] = [join(root, 'data'), join(root, 'audit.jsonl')];
      expect(makeWritableFolders([data, log, root])).toEqual([data]);
      expect(existsSync(data)).toBe(true);
      expect(existsSync(log)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('on Linux with landrun: wraps the same pledge start invocation', () => {
    const plan = planOsSandbox({
      config: { rootDir: '/srv/app', egress: { allow: ['api.example'] } },
      capabilities: ['fs:write:data'],
      port: 8080,
      platform: 'linux',
      which: (b) => (b === 'landrun' ? '/usr/bin/landrun' : null),
      program: '/usr/bin/node',
      args: ['/srv/app/node_modules/pledgestack/dist/bin.js', 'start', '--sandbox'],
    });
    expect(plan.command).toBe('/usr/bin/landrun');
    expect(plan.profile.net.bindTcp).toEqual([8080]);
    expect(plan.profile.net.connectTcp).toEqual([80, 443]);
    expect(plan.profile.fs.write).toContain('/srv/app/data');
    expect(plan.args.slice(plan.args.indexOf('--'))).toEqual(['--', '/usr/bin/node', '/srv/app/node_modules/pledgestack/dist/bin.js', 'start', '--sandbox']);
  });
});
