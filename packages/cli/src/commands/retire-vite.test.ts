/**
 * ROADMAP-2 goal 115: the `retire-vite` codemod moves a project off
 * `bundler: 'vite'` (supported until 2027-06-30) onto PledgePack.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REGISTERED_CODEMODS, retireViteInPackageJson, runCodemod } from './codemod';
import { viteDevWarning, resetViteDevWarningForTests } from './dev';
import { loadConfig } from '../config-loader';

const retire = REGISTERED_CODEMODS.find((c) => c.name === 'retire-vite')!;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('retire-vite codemod (goal 115)', () => {
  it("drops bundler: 'vite' from pledge.config.* and keeps other bundlers and other files", () => {
    const config = "import { defineConfig } from 'pledgestack';\n\nexport default defineConfig({\n  bundler: 'vite',\n  appDir: 'app',\n});\n";
    const out = retire.transform(config, '/p/pledge.config.ts');
    expect(out).toEqual({ code: "import { defineConfig } from 'pledgestack';\n\nexport default defineConfig({\n  appDir: 'app',\n});\n", changes: 1 });
    expect(retire.transform(out.code, '/p/pledge.config.ts').changes).toBe(0);
    expect(retire.transform("export default { bundler: 'pledgepack' };\n", '/p/pledge.config.ts').changes).toBe(0);
    expect(retire.transform("  bundler: 'pledgepack',\n", '/p/pledge.config.production.ts').changes).toBe(0);
    expect(retire.transform("const x = {\n  bundler: 'vite',\n};\n", '/p/app/page.tsx').changes).toBe(0);
    // CRLF configs stay CRLF.
    expect(retire.transform("export default {\r\n  bundler: \"vite\",\r\n  port: 3000,\r\n};\r\n", 'C:\\p\\pledge.config.mjs').code).toBe('export default {\r\n  port: 3000,\r\n};\r\n');
  });

  it('removes imports of the Vite adapter anywhere', () => {
    const src = "import { createViteBundler } from 'pledgestack-bundler-vite';\nimport '@pledgestack/bundler-vite';\nimport { x } from 'pledgestack-bundler-vite-extra';\nexport const y = 1;\n";
    expect(retire.transform(src, '/p/scripts/dev.ts')).toEqual({
      code: "import { x } from 'pledgestack-bundler-vite-extra';\nexport const y = 1;\n",
      changes: 2,
    });
  });

  it('removes the adapter from package.json and keeps its formatting', () => {
    const pkg = '{\n    "name": "a",\n    "devDependencies": {\n        "pledgestack-bundler-vite": "^0.2.0",\n        "pledgepack": "^0.6.0"\n    }\n}\n';
    expect(retireViteInPackageJson(pkg)).toEqual({
      code: '{\n    "name": "a",\n    "devDependencies": {\n        "pledgepack": "^0.6.0"\n    }\n}\n',
      changes: 1,
    });
    expect(retireViteInPackageJson('{"name":"a"}').changes).toBe(0);
  });

  it('`pledge codemod retire-vite <dir>` migrates a project: the config loads with PledgePack', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const dir = mkdtempSync(join(tmpdir(), 'pledge-retire-vite-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'app'));
    writeFileSync(join(dir, 'app', 'page.tsx'), 'export default function Page() { return null; }\n');
    writeFileSync(join(dir, 'pledge.config.mjs'), "export default {\n  bundler: 'vite',\n  appDir: 'app',\n};\n");
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'a', devDependencies: { 'pledgestack-bundler-vite': '^0.2.0' } }, null, 2) + '\n');
    // Loaded before the migration from a copy (ESM caches a module by URL).
    const before = mkdtempSync(join(tmpdir(), 'pledge-retire-vite-before-'));
    dirs.push(before);
    writeFileSync(join(before, 'pledge.config.mjs'), readFileSync(join(dir, 'pledge.config.mjs')));
    expect((await loadConfig(before)).bundler).toBe('vite');

    const dry = await runCodemod({ name: 'retire-vite', path: dir, dryRun: true });
    expect(dry).toEqual({ filesChanged: 2, totalChanges: 2 });
    expect(readFileSync(join(dir, 'pledge.config.mjs'), 'utf8')).toContain("bundler: 'vite'");

    expect(await runCodemod({ name: 'retire-vite', path: dir })).toEqual({ filesChanged: 2, totalChanges: 2 });
    expect((await loadConfig(dir)).bundler ?? 'pledgepack').toBe('pledgepack');
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))).toEqual({ name: 'a', devDependencies: {} });
    expect(await runCodemod({ name: 'retire-vite', path: dir })).toEqual({ filesChanged: 0, totalChanges: 0 });
  });

  it('the pledge dev deprecation notice names the codemod and the end date', () => {
    resetViteDevWarningForTests();
    const msg = viteDevWarning('vite')!;
    expect(msg).toContain('2027-06-30');
    expect(msg).toContain('pledge codemod retire-vite');
  });
});
