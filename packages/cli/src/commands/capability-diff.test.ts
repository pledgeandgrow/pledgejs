/** `pledge audit capabilities`: what dependencies can do, and what changed. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CAPABILITY_LOCK_FILE, capabilitiesCommand, capabilityLockFromReport, diffCapabilityLocks, formatCapabilityDiff, formatCapabilityDiffMarkdown,
  MANIFEST_FILE, nameKind, parseCapabilityLock, serializeCapabilityLock,
} from './capability-diff';

const lock = (packages: Record<string, string[]>) => capabilityLockFromReport(packages);

describe('capability lock', () => {
  it('normalises a report: sorted, unique, empty entries dropped', () => {
    expect(capabilityLockFromReport({ sharp: ['fs', 'fs'], 'app/orders/page.tsx': ['net', 'db'], quiet: [] })).toEqual({
      lockVersion: 1, packages: { 'app/orders/page.tsx': ['db', 'net'], sharp: ['fs'] },
    });
    expect(() => capabilityLockFromReport({ a: ['not a cap!'] })).toThrow(/array of capabilities/);
    expect(() => capabilityLockFromReport([])).toThrow(/must be an object/);
    const l = lock({ b: ['net:api.stripe.com'], a: ['fs'] });
    expect(parseCapabilityLock(serializeCapabilityLock(l))).toEqual(l);
    expect(() => parseCapabilityLock('{"lockVersion":2,"packages":{}}')).toThrow(/unsupported lockVersion/);
    expect(nameKind('left-pad')).toBe('package');
    expect(nameKind('@scope/pkg')).toBe('package');
    expect(nameKind('app/orders/page.tsx')).toBe('module');
  });

  it('reports a dependency that now wants net and fs', () => {
    const diff = diffCapabilityLocks(lock({ 'left-pad': [], sharp: ['fs'] }), lock({ 'left-pad': ['net', 'fs'], sharp: ['fs'] }), 'origin/main');
    expect(diff.gained).toEqual([{ name: 'left-pad', kind: 'package', added: ['fs', 'net'], removed: [], isNew: true }]);
    expect(diff.reduced).toEqual([]);
    expect(formatCapabilityDiff(diff)).toBe('  + left-pad (new) now uses: fs, net\n');
  });

  it('a host is covered by bare net; widening to bare net is a gain, narrowing is a reduction', () => {
    expect(diffCapabilityLocks(lock({ sdk: ['net'] }), lock({ sdk: ['net:api.example.com'] })).gained).toEqual([]);
    expect(diffCapabilityLocks(lock({ sdk: ['net'] }), lock({ sdk: ['net:api.example.com'] })).reduced).toEqual([
      { name: 'sdk', kind: 'package', added: [], removed: ['net'], isNew: false },
    ]);
    expect(diffCapabilityLocks(lock({ sdk: ['net:api.example.com'] }), lock({ sdk: ['net'] })).gained[0].added).toEqual(['net']);
    expect(diffCapabilityLocks(lock({ sdk: ['net:a.example'] }), lock({ sdk: ['net:b.example'] })).gained[0]).toMatchObject({ added: ['net:b.example'], removed: ['net:a.example'] });
  });

  it('a removed package is a reduction, never a failure', () => {
    const diff = diffCapabilityLocks(lock({ gone: ['fs'] }), lock({}));
    expect(diff.gained).toEqual([]);
    expect(diff.reduced).toEqual([{ name: 'gone', kind: 'package', added: [], removed: ['fs'], isNew: false }]);
  });

  it('formats a pull-request comment: dependencies first, app code apart', () => {
    const diff = diffCapabilityLocks(
      lock({ 'left-pad': ['env'], old: ['fs'] }),
      lock({ 'left-pad': ['env', 'net', 'fs'], 'new|dep': ['process'], 'app/api/pay/route.ts': ['net:api.stripe.com'] }),
      'origin/main',
    );
    const text = formatCapabilityDiffMarkdown(diff);
    expect(text).toContain('<!-- pledge-capability-diff -->');
    expect(text).toContain('**2 dependencies can now do more.**');
    expect(text).toContain('| `left-pad` | `fs`, `net` | — | changed |');
    expect(text).toContain('| `new\\|dep` | `process` | — | new dependency |');
    expect(text).toContain('- `app/api/pay/route.ts`: `net:api.stripe.com`');
    expect(text).toContain('Reduced: `old` (no longer fs).');
    expect(formatCapabilityDiffMarkdown(diffCapabilityLocks(lock({ a: ['fs'] }), lock({ a: ['fs'] })))).toContain('No dependency or module changed what it can do.');
  });
});

describe('pledge audit capabilities', () => {
  let root: string;
  let out: string[];
  const manifest = (report: Record<string, string[]>) => {
    mkdirSync(join(root, '.pledge'), { recursive: true });
    writeFileSync(join(root, '.pledge', MANIFEST_FILE), JSON.stringify({ capabilities_report: report }));
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pledge-caps-'));
    out = [];
    vi.spyOn(console, 'error').mockImplementation((m) => { out.push(String(m)); });
    vi.spyOn(process.stderr, 'write').mockImplementation((m) => { out.push(String(m)); return true; });
    vi.spyOn(process.stdout, 'write').mockImplementation((m) => { out.push(String(m)); return true; });
  });
  afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

  it('needs a build', () => {
    expect(capabilitiesCommand(root)).toBe(1);
    expect(out.join('')).toMatch(/run `pledge build` first/);
  });

  it('writes the lock, then --check passes until a dependency gains a capability', () => {
    manifest({ sharp: ['fs'], 'left-pad': [] });
    expect(capabilitiesCommand(root)).toBe(0);
    expect(JSON.parse(readFileSync(join(root, CAPABILITY_LOCK_FILE), 'utf8'))).toEqual({ lockVersion: 1, packages: { sharp: ['fs'] } });
    expect(capabilitiesCommand(root, { check: true })).toBe(0);

    manifest({ sharp: ['fs'], 'left-pad': ['net', 'fs'] });
    out.length = 0;
    expect(capabilitiesCommand(root, { check: true })).toBe(1);
    expect(out.join('')).toContain('+ left-pad (new) now uses: fs, net');
    expect(out.join('')).toMatch(/Review them, then run `pledge audit capabilities` and commit the lock/);

    // Reviewed: update the lock, the check passes again and the update prints what changed.
    out.length = 0;
    expect(capabilitiesCommand(root)).toBe(0);
    expect(out.join('')).toContain('+ left-pad (new) now uses: fs, net');
    expect(capabilitiesCommand(root, { check: true })).toBe(0);
  });

  it('--check passes when a dependency only loses capabilities', () => {
    manifest({ sharp: ['fs', 'net'] });
    capabilitiesCommand(root);
    manifest({ sharp: ['fs'] });
    expect(capabilitiesCommand(root, { check: true })).toBe(0);
  });

  it('--diff <ref> compares the committed lock at the ref with the working tree, as a PR comment', () => {
    manifest({ sharp: ['fs'], 'left-pad': ['net'] });
    capabilitiesCommand(root);
    out.length = 0;
    const readAtRef = (ref: string, file: string) => (ref === 'origin/main' && file === CAPABILITY_LOCK_FILE ? serializeCapabilityLock(capabilityLockFromReport({ sharp: ['fs'] })) : null);
    expect(capabilitiesCommand(root, { diff: 'origin/main', markdown: true, readAtRef })).toBe(0);
    expect(out.join('')).toContain('| `left-pad` | `net` | — | new dependency |');
    // No lock at the ref yet: everything is new.
    out.length = 0;
    expect(capabilitiesCommand(root, { diff: 'v0', json: true, readAtRef })).toBe(0);
    expect(JSON.parse(out.join('')).gained.map((g: { name: string }) => g.name)).toEqual(['left-pad', 'sharp']);
  });

  it('refuses a git ref that could be read as an option', () => {
    manifest({ a: ['fs'] });
    capabilitiesCommand(root);
    out.length = 0;
    expect(capabilitiesCommand(root, { diff: '--output=/etc/passwd' })).toBe(1);
    expect(out.join('')).toMatch(/invalid git ref/);
  });
});
