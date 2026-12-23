import { afterEach, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Diagnostic } from './doctor';
import { checkRbacLocales } from './doctor-rbac';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function warnings(code: string, i18n: object | null = { locales: ['en', 'de'], defaultLocale: 'en' }, file = 'lib/roles.ts'): string[] {
  const root = mkdtempSync(join(tmpdir(), 'pledge-doctor-rbac-'));
  roots.push(root);
  mkdirSync(join(root, 'lib'));
  writeFileSync(join(root, file), code);
  const diags: Diagnostic[] = [];
  checkRbacLocales({ rootDir: root, appDir: 'app', i18n } as never, diags);
  return diags.map((d) => `${d.level} ${d.message} ${d.fix}`);
}
const IMPORT = "import { RBACManager } from 'pledgestack/auth';\n";

it('warns about RBACManager without locales in an app with i18n', () => {
  for (const call of ['new RBACManager()', 'new RBACManager({ defaultDeny: true })']) {
    expect(warnings(`${IMPORT}export const rbac = ${call};`)).toEqual([expect.stringMatching(/^warning lib\/roles\.ts: .*\/de\/admin new RBACManager\(\{ locales: \["en","de"\] \}\)$/)]);
  }
});

it('reads middleware.ts in the project root too', () => {
  expect(warnings(`${IMPORT}new RBACManager();`, undefined, 'middleware.ts')).toEqual([expect.stringContaining('warning middleware.ts: ')]);
});

it('says nothing when all is well or it cannot tell', () => {
  for (const call of ["new RBACManager({ locales: ['en', 'de'] })", 'new RBACManager({ ...options })', 'new RBACManager(options)', 'null; // new RBACManager()']) {
    expect(warnings(`${IMPORT}export const rbac = ${call};`), call).toEqual([]);
  }
  expect(warnings('class RBACManager {}\nnew RBACManager();')).toEqual([]);
  expect(warnings(`${IMPORT}new RBACManager();`, null)).toEqual([]);
});
