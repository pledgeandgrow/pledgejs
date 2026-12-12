// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { doctorCommand, runDoctorChecks } from './doctor';
import { DOCTOR_FIXES, applyDoctorFixes, type DoctorFixId } from './doctor-fix';

/**
 * ROADMAP-2 goal 123: every fixable doctor check has a test that seeds the
 * problem, runs the fix and shows the check no longer reports it.
 */
let root: string;
let config: PledgeConfig;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pledge-doctor-fix-'));
  config = { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone' } as PledgeConfig;
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { pledgestack: '*', react: '*', 'react-dom': '*' }, devDependencies: { typescript: '*' } }));
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { jsx: 'react-jsx', strict: true } }, null, 2));
  mkdirSync(join(root, 'app'));
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function P() { return null; }\n');
  writeFileSync(join(root, 'app', 'layout.tsx'), 'export default function L({ children }: { children: unknown }) { return children; }\n');
  writeFileSync(join(root, '.gitignore'), 'node_modules\n.env*\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const fixIds = async () => (await runDoctorChecks(config)).map((d) => d.fixId).filter(Boolean);

/** Seeds the problem for each fix. */
const seed: Record<DoctorFixId, () => void> = {
  'app-dir': () => rmSync(join(root, 'app'), { recursive: true }),
  'root-page': () => rmSync(join(root, 'app', 'page.tsx')),
  'root-layout': () => rmSync(join(root, 'app', 'layout.tsx')),
  'tsconfig-jsx': () => writeFileSync(join(root, 'tsconfig.json'), '{\n\t"compilerOptions": {\n\t\t"strict": true\n\t}\n}\n'),
  'gitignore-env': () => {
    writeFileSync(join(root, '.gitignore'), 'node_modules');
    writeFileSync(join(root, '.env'), 'PLEDGE_SECRET=x\n');
  },
};

describe('pledge doctor --fix (goal 123)', () => {
  it('a healthy project has nothing to fix', async () => {
    expect(await fixIds()).toEqual([]);
    expect(applyDoctorFixes(config, await runDoctorChecks(config))).toEqual([]);
  });

  for (const id of Object.keys(DOCTOR_FIXES) as DoctorFixId[]) {
    it(`fixes ${id}`, async () => {
      seed[id]();
      expect(await fixIds()).toContain(id);
      const done = applyDoctorFixes(config, await runDoctorChecks(config));
      expect(done.length).toBeGreaterThan(0);
      expect(await fixIds()).not.toContain(id);
      // Idempotent: a second run changes nothing.
      expect(DOCTOR_FIXES[id](config)).toBeNull();
    });
  }

  it('keeps user content: tsconfig indentation and other options, .gitignore lines', async () => {
    seed['tsconfig-jsx']();
    seed['gitignore-env']();
    applyDoctorFixes(config, await runDoctorChecks(config));
    expect(readFileSync(join(root, 'tsconfig.json'), 'utf-8')).toBe('{\n\t"compilerOptions": {\n\t\t"strict": true,\n\t\t"jsx": "react-jsx"\n\t}\n}\n');
    expect(readFileSync(join(root, '.gitignore'), 'utf-8')).toBe('node_modules\n# environment files hold secrets (pledge doctor --fix)\n.env*\n!.env.example\n');
  });

  it('never overwrites: a tsconfig with comments is left alone, existing pages are kept', async () => {
    writeFileSync(join(root, 'tsconfig.json'), '{\n  // mine\n  "compilerOptions": {}\n}\n');
    expect(DOCTOR_FIXES['tsconfig-jsx'](config)).toBeNull();
    expect(readFileSync(join(root, 'tsconfig.json'), 'utf-8')).toContain('// mine');
    writeFileSync(join(root, 'app', 'page.tsx'), 'mine');
    expect(DOCTOR_FIXES['root-page'](config)).toBeNull();
    expect(readFileSync(join(root, 'app', 'page.tsx'), 'utf-8')).toBe('mine');
  });

  it('doctorCommand --fix applies the fixes and reports them', async () => {
    seed['app-dir']();
    const lines: unknown[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(...a));
    try {
      await doctorCommand(config, { fix: true });
    } finally {
      log.mockRestore();
    }
    const out = lines.join('\n');
    expect(out).toContain('created app/');
    expect(out).toContain('created app/page.tsx');
    expect(existsSync(join(root, 'app', 'layout.tsx'))).toBe(true);
  });
});
