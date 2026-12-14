// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { TEMPLATES, generateGitignore, generatePackageJson, generateTsConfig } from '../../../create-pledge-app/src/index';
import { loadConfig } from '../config-loader';
import { runDoctorChecks } from './doctor';

const templatesDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'create-pledge-app', 'templates');
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/**
 * ROADMAP-2 goal 155: every starter passes `pledge doctor` (cookies,
 * headers, CSP, sessions, secrets, capabilities, rate limits) with no
 * warning. Each is scaffolded like create-pledge-app does (template +
 * generated package.json, tsconfig.json and .gitignore), its own
 * pledge.config.ts loaded with the real config loader.
 *
 * One check depends on `pnpm install`, not on the starter: whether the
 * pledgepack package is installed and recent enough (create-pledge-app
 * pins the npm `latest` at scaffold time). It is left out here.
 */
describe('starters pass pledge doctor (goal 155)', () => {
  for (const t of TEMPLATES) {
    it(t, async () => {
      const dir = mkdtempSync(join(tmpdir(), `pledge-starter-${t}-`));
      // The installed framework, as `pnpm install` links it.
      mkdirSync(join(dir, 'node_modules'));
      symlinkSync(join(templatesDir, '..', '..', 'cli'), join(dir, 'node_modules', 'pledgestack'), 'junction');
      dirs.push(dir);
      cpSync(join(templatesDir, t), dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), JSON.stringify(generatePackageJson(t, { pledgestack: '^1.0.0', pledgepack: '^0.5.0' }, t), null, 2));
      writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(generateTsConfig(), null, 2));
      writeFileSync(join(dir, '.gitignore'), generateGitignore());
      const config = await loadConfig(dir);
      const diags = await runDoctorChecks(config, { production: false });
      const installDependent = (d: { category: string }) => d.category === 'PledgePack';
      expect(diags.filter((d) => (d.level === 'warning' || d.level === 'error') && !installDependent(d)).map((d) => `${d.category}: ${d.message}`)).toEqual([]);
    });
  }
});
