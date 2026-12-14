/**
 * ROADMAP goal 88: every codemod has a fixture test.
 *
 * Fixtures live in packages/cli/test/fixtures/codemods/<codemod-name>/ as
 * `[<case>.]input.<ext>` → `[<case>.]output.<ext>` pairs (outside src/ so
 * they are neither compiled nor linted). A codemod without a fixture dir,
 * or a fixture dir without a codemod, fails here.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REGISTERED_CODEMODS, UPGRADE_CODEMODS, UPGRADE_CODEMOD_FILES, applyUpgradeCodemods } from './codemod';
import { compareVersions } from './upgrade';

const FIXTURES = join(__dirname, '..', '..', 'test', 'fixtures', 'codemods');
const lf = (s: string) => s.replace(/\r\n/g, '\n');
const read = (...p: string[]) => lf(readFileSync(join(...p), 'utf-8'));

function cases(name: string): Array<{ label: string; input: string; output: string }> {
  const dir = join(FIXTURES, name);
  return readdirSync(dir).flatMap((f) => {
    const m = /^(?:(.+)\.)?input\.(\w+)$/.exec(f);
    if (!m) return [];
    const out = `${m[1] ? `${m[1]}.` : ''}output.${m[2]}`;
    return [{ label: f, input: join(dir, f), output: join(dir, out) }];
  });
}

describe('codemod fixtures (ROADMAP goal 88)', () => {
  it('every registered codemod has a fixture dir with at least one input/output pair, and every fixture dir has a codemod', () => {
    const names = REGISTERED_CODEMODS.map((c) => c.name).sort();
    expect(readdirSync(FIXTURES).sort()).toEqual(names);
    for (const name of names) {
      const cs = cases(name);
      expect(cs.length, `${name} has no input.* fixture`).toBeGreaterThan(0);
      for (const c of cs) expect(existsSync(c.output), `${c.output} missing`).toBe(true);
    }
  });

  for (const codemod of REGISTERED_CODEMODS) {
    describe(codemod.name, () => {
      for (const c of existsSync(join(FIXTURES, codemod.name)) ? cases(codemod.name) : []) {
        it(`${c.label} → expected output`, () => {
          const input = read(c.input);
          const expected = read(c.output);
          const result = codemod.transform(input, c.input);
          expect(result.code).toBe(expected);
          // A fixture whose output equals its input is a no-op case and must report no changes.
          expect(result.changes > 0).toBe(input !== expected);
        });
      }
    });
  }

  it('react-only-config is idempotent on its own output', () => {
    const codemod = REGISTERED_CODEMODS.find((c) => c.name === 'react-only-config')!;
    for (const c of cases('react-only-config')) {
      const once = read(c.output);
      expect(codemod.transform(once, c.output)).toEqual({ code: once, changes: 0 });
    }
  });
});

describe('pledge upgrade applies breaking-change codemods (ROADMAP goal 88)', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('every upgrade codemod is registered, has fixtures and only targets pledge.config files', () => {
    for (const u of UPGRADE_CODEMODS) {
      expect(REGISTERED_CODEMODS.some((c) => c.name === u.name)).toBe(true);
      expect(cases(u.name).length).toBeGreaterThan(0);
    }
    for (const f of UPGRADE_CODEMOD_FILES) expect(f).toMatch(/^pledge\.config(\.\w+)?\.(ts|js|mjs)$/);
  });

  it('crossing 0.3.0 rewrites pledge.config.ts; staying below or starting above does nothing', async () => {
    dir = mkdtempSync(join(tmpdir(), 'pledge-upgrade-codemod-'));
    const input = read(FIXTURES, 'react-only-config', 'input.ts');
    const cfg = join(dir, 'pledge.config.ts');
    writeFileSync(cfg, input);
    writeFileSync(join(dir, 'page.tsx'), "import Link from 'next/link';\n");

    expect(await applyUpgradeCodemods(dir, '0.2.0', '0.2.9', compareVersions)).toEqual([]);
    expect(await applyUpgradeCodemods(dir, '0.3.0', '0.4.0', compareVersions)).toEqual([]);
    expect(read(cfg)).toBe(input);

    const dry = await applyUpgradeCodemods(dir, '0.2.0', '0.3.0', compareVersions, { dryRun: true });
    expect(dry.map((a) => a.file)).toEqual(['pledge.config.ts']);
    expect(read(cfg)).toBe(input);

    await applyUpgradeCodemods(dir, '0.2.0', '0.3.0', compareVersions);
    expect(read(cfg)).toBe(read(FIXTURES, 'react-only-config', 'output.ts'));
    // User source is never touched by upgrade.
    expect(read(dir, 'page.tsx')).toBe("import Link from 'next/link';\n");
  });

  it('upgrade.ts calls applyUpgradeCodemods and never runs a migration codemod over user source', () => {
    const src = readFileSync(join(__dirname, 'upgrade.ts'), 'utf-8');
    expect(src).toMatch(/applyUpgradeCodemods\(/);
    expect(src).not.toMatch(/runCodemod\(/);
  });
});
