import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import type { PledgeConfig } from 'pledgestack-shared';
import { writeRouteTypes } from 'pledgestack-core';
import pledge from 'pledgestack-eslint-plugin';
import { generatePackageJson } from './index';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const TEMPLATES = join(REPO, 'packages/create-pledge-app/templates');
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/**
 * Type-checks a starter against the real toolkit sources (`pledgestack/server`
 * stubbed), with its generated route types (typed routes: `definePage`,
 * `href` and the search params of links are checked like in an app).
 */
async function typecheck(template: string): Promise<string[]> {
  const root = join(TEMPLATES, template);
  const stubDir = mkdtempSync(join(tmpdir(), 'pledge-starter-'));
  dirs.push(stubDir);
  const stub = join(stubDir, 'pledgestack-server.d.ts');
  writeFileSync(stub, `export declare function cookies(setter?: (jar: { set(name: string, value: string, o?: Record<string, unknown>): void }) => void): Promise<Record<string, string>> & Record<string, string>;\nexport declare function csrfToken(): string;\nexport declare function clientIp(): string | undefined;\n`
    + `import type { InputSchema, KitSchema } from 'pledgestack-shared';\nexport declare function cookie<T>(name: string, schema: KitSchema<T>): T | undefined;\nexport declare function cookie<T>(name: string, schema: InputSchema<T>): T | undefined;\n`
    + `export { safeValidate, untrusted, validate, type ValidationOutcome } from 'pledgestack-shared';\n`);
  const client = join(stubDir, 'pledgestack-client.d.ts');
  const src = (p: string) => JSON.stringify(join(REPO, p).replace(/\\/g, '/'));
  writeFileSync(client, [
    `export declare function island<P>(name: string, component: (props: P) => unknown): (props: P) => import('react').ReactNode;`,
    `export declare function sprout<P>(name: string, component: (props: P) => unknown): (props: P & { grow?: 'load' | 'visible' | 'idle' | 'interaction' | 'media' }) => import('react').ReactNode;`,
    `export { definePage } from ${src('packages/client/src/define-page')};`,
    `export { href, route } from ${src('packages/shared/src/route-href')};`,
    '',
  ].join('\n'));
  const routeTypes = join(stubDir, 'route-types.d.ts');
  await writeRouteTypes({ rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone' } as PledgeConfig, routeTypes);
  const pledgestack = join(stubDir, 'pledgestack.d.ts');
  writeFileSync(pledgestack, `export declare function defineConfig<T>(c: T): T;\nexport type { PageInputProps } from 'pledgestack-shared';\n`);
  const types = join(REPO, 'packages/kit/node_modules/@types');
  const program = ts.createProgram([...walk(root), routeTypes], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
    skipLibCheck: true,
    isolatedModules: true,
    typeRoots: [types],
    types: ['node'],
    baseUrl: root,
    paths: {
      'pledgestack/kit': [join(REPO, 'packages/kit/src/index.ts')],
      'pledgestack/kit/react': [join(REPO, 'packages/kit/src/react.tsx')],
      'pledgestack/kit/chart': [join(REPO, 'packages/kit/src/chart.tsx')],
      'pledgestack/client': [client],
      'pledgestack/secret': [join(REPO, 'packages/secret/src/index.ts')],
      'pledgestack/auth': [join(REPO, 'packages/auth/src/index.ts')],
      'pledgestack/server': [stub],
      'pledgestack/config': [pledgestack],
      pledgestack: [pledgestack],
      'pledgestack-shared': [join(REPO, 'packages/shared/src/index.ts')],
      react: [join(types, 'react/index.d.ts')],
      'react/jsx-runtime': [join(types, 'react/jsx-runtime.d.ts')],
    },
  });
  const rootFwd = root.replace(/\\/g, '/');
  return ts.getPreEmitDiagnostics(program)
    .filter((d) => d.file && d.file.fileName.startsWith(rootFwd))
    .map((d) => `${relative(root, d.file!.fileName)}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
}

const STARTERS = {
  dashboard: ['app/orders/page.tsx', 'app/orders/new/page.tsx', 'app/api/orders/route.ts', 'app/api/orders/refund/route.ts', 'app/audit/page.tsx', 'app/lib/permissions.ts'],
  ecommerce: ['app/products/[slug]/page.tsx', 'app/cart/page.tsx', 'app/api/cart/route.ts', 'app/api/checkout/route.ts', 'app/api/webhooks/payments/route.ts', 'app/admin/products/page.tsx', 'app/checkout/test/page.tsx', 'app/orders/[id]/page.tsx', 'app/admin/orders/page.tsx', 'app/api/orders/refund/route.ts'],
  admin: ['app/users/page.tsx', 'app/roles/page.tsx', 'app/tenants/page.tsx', 'app/audit/page.tsx', 'app/settings/page.tsx', 'app/jobs/page.tsx', 'app/MembersChart.sprout.tsx', 'app/dev/emails/route.ts'],
  portal: ['app/projects/page.tsx', 'app/projects/[id]/page.tsx', 'app/api/projects/[id]/files/route.ts', 'app/files/[...key]/route.ts', 'app/api/invites/route.ts', 'app/lib/permissions.ts'],
} as const;

describe('toolkit starters (ROADMAP goals 83–85)', () => {
  for (const [template, files] of Object.entries(STARTERS)) {
    it(`${template}: ships the toolkit features and type-checks against pledgestack/kit`, async () => {
      for (const f of files) expect(existsSync(join(TEMPLATES, template, f)), f).toBe(true);
      const all = walk(join(TEMPLATES, template)).map((f) => readFileSync(f, 'utf8')).join('\n');
      // Every starter is tenant-scoped, permission-checked and CSRF-protected.
      expect(all).toMatch(/definePermissions\(/);
      expect(all).toMatch(/\.assert\(ctx\.user, '/);
      expect(all).toMatch(/handleRequest\(request/);
      expect(all).toMatch(/csrfToken\(\)/);
      expect(all).not.toMatch(/dangerouslySetInnerHTML/);
      expect(await typecheck(template)).toEqual([]);
    }, 60_000);
  }

  it('toolkit starters depend on pledgestack alone: the toolkit ships inside it', () => {
    const v = { pledgestack: '^0.9.0', pledgepack: '^0.5.0' };
    for (const template of ['ecommerce', undefined]) {
      const deps = generatePackageJson('x', v, template).dependencies;
      expect(deps).toMatchObject({ pledgestack: '^0.9.0' });
      expect(Object.keys(deps).filter((n) => n.includes('pledge'))).toEqual(['pledgestack']);
    }
  });

  it('seeds data and never hard-codes secrets', () => {
    for (const template of Object.keys(STARTERS)) {
      const all = walk(join(TEMPLATES, template)).map((f) => readFileSync(f, 'utf8')).join('\n');
      expect(all, template).not.toMatch(/(sk_live|whsec_[A-Za-z0-9]{8,}|password\s*[:=]\s*'[^']+')/);
    }
  });
});

/** ROADMAP-5 goal 526: `npm run lint` of a new app has nothing to report, and nothing is switched off to get there. */
describe('every starter passes the recommended lint rules', () => {
  const lint = async (dir: string) => {
    const eslint = new ESLint({
      cwd: dir,
      overrideConfigFile: true,
      allowInlineConfig: false,
      overrideConfig: [{ files: ['**/*.{ts,tsx}'], languageOptions: { parser: tseslint.parser as never } }, ...pledge.configs.recommended],
    });
    const results = await eslint.lintFiles(['.']);
    expect(results.length).toBeGreaterThan(3);
    return results.flatMap((r) => r.messages.map((m) => `${relative(dir, r.filePath)}:${m.line} ${m.ruleId}: ${m.message}`));
  };
  it.each(readdirSync(TEMPLATES).filter((name) => statSync(join(TEMPLATES, name)).isDirectory()))('%s', async (template) => {
    expect(await lint(join(TEMPLATES, template))).toEqual([]);
  }, 60_000);
});
