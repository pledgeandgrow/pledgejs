import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

/**
 * ROADMAP-2 goal 158: the security regression corpus in SECURITY.md is
 * checked by scripts/check-security-tests.mjs — every SR entry names an
 * existing test, and every security-fix test file is listed.
 */
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const script = join(repoRoot, 'scripts', 'check-security-tests.mjs');
const securityMd = readFileSync(join(repoRoot, 'SECURITY.md'), 'utf-8').replace(/\r\n/g, '\n');

let tmp: string | undefined;
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

function check(md?: string) {
  const env = { ...process.env };
  if (md !== undefined) {
    tmp = mkdtempSync(join(tmpdir(), 'sec-corpus-'));
    env.PLEDGE_SECURITY_MD = join(tmp, 'SECURITY.md');
    writeFileSync(env.PLEDGE_SECURITY_MD, md);
  }
  return spawnSync(process.execPath, [script], { encoding: 'utf-8', env });
}

describe('security regression corpus (goal 158)', () => {
  it('passes on the repository', () => {
    const r = check();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/regression corpus: \d+ SECURITY\.md entries/);
  });

  it('fails when an entry names a test that does not exist', () => {
    const r = check(securityMd.replace('strips $ne (the classic auth-bypass) by default', 'a test nobody wrote'));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('has no test named "a test nobody wrote"');
  });

  it('fails when an entry names a missing file, or ids are out of order', () => {
    const r = check(securityMd.replace('packages/kit/src/email.test.ts', 'packages/kit/src/gone.test.ts').replace('**SR-002**', '**SR-009**'));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('gone.test.ts does not exist');
    expect(r.stderr).toContain('out of order');
  });

  it('fails when a security-fix test file is not in the corpus', () => {
    const md = securityMd.split('\n').filter((l) => !l.includes('packages/privacy/src/privacy-fixes.test.ts')).join('\n');
    const renumbered = md.replace(/\*\*SR-(\d{3})\*\*/g, (() => { let i = 0; return () => `**SR-${String(++i).padStart(3, '0')}**`; })());
    const r = check(renumbered);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('packages/privacy/src/privacy-fixes.test.ts holds security fix tests but no SECURITY.md corpus entry names it');
  });
});
