import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import { openDevSession } from './dev-sessions';
import { prepareDevPolicyArgs } from './index';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'pledge-sessions-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('two `pledge dev` in one project', () => {
  it('a second start rewrites nothing the first one serves, and drops what is out of date', () => {
    mkdirSync(join(dir, 'app'), { recursive: true });
    writeFileSync(join(dir, 'app/page.tsx'), "export const hydration = 'full';\nexport default () => null;");
    const config = { rootDir: dir, appDir: 'app', outDir: '.pledge' } as PledgeConfig;
    prepareDevPolicyArgs(config);
    const files = (readdirSync(join(dir, '.pledge'), { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
    expect(files.length).toBeGreaterThan(2);
    const old = new Date(1_600_000_000_000);
    for (const f of files) utimesSync(f, old, old);
    const stale = join(dir, '.pledge/gen/client/stale.tsx');
    writeFileSync(stale, '');
    prepareDevPolicyArgs(config);
    expect(files.filter((f) => statSync(f).mtimeMs !== old.getTime())).toEqual([]);
    expect(existsSync(stale)).toBe(false);
  });

  it('knows whether another session of the project runs', () => {
    const sessions = join(dir, '.pledge/dev-sessions');
    const first = openDevSession(dir);
    expect(first.alone).toBe(true);
    expect(readdirSync(sessions)).toEqual([String(process.pid)]);
    writeFileSync(join(sessions, String(process.ppid)), ''); // runs
    writeFileSync(join(sessions, '2147483646'), ''); // ended without cleaning up
    const second = openDevSession(dir);
    expect(second.alone).toBe(false);
    expect(readdirSync(sessions).sort()).toEqual([String(process.pid), String(process.ppid)].sort());
    second.close();
    first.close();
    expect(readdirSync(sessions)).toEqual([String(process.ppid)]);
    expect(readFileSync(join(sessions, String(process.ppid)), 'utf8')).toBe('');
  });
});
