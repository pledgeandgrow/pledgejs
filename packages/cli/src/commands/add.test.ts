import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Linter } from 'eslint';
import ts from 'typescript';
import tseslint from 'typescript-eslint';
import pledge from 'pledgestack-eslint-plugin';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  addCommand, generateAuth, generatePayments, generateResource, grantsDataFolder, nextMigrationId, parseFieldSpec, STUB_MARKER, writeGenerated,
} from './add';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function tempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pledge-add-'));
  dirs.push(dir);
  return dir;
}

/**
 * Type-checks the generated project against the real pledgestack/kit and
 * pledgestack-auth sources. `pledgestack/server` (cookies) is stubbed: it
 * would pull in the whole server graph for one function.
 */
function typecheck(root: string, files: string[]): string[] {
  const stub = join(root, '.stubs', 'pledgestack-server.d.ts');
  mkdirSync(join(root, '.stubs'), { recursive: true });
  writeFileSync(stub, `export declare function cookies(setter?: (jar: { set(name: string, value: string, o?: Record<string, unknown>): void }) => void): Promise<Record<string, string>> & Record<string, string>;\nexport declare function csrfToken(): string;\nexport declare function clientIp(): string | undefined;\nimport type { InputSchema, KitSchema } from 'pledgestack-shared';\nexport declare function cookie<T>(name: string, schema: KitSchema<T>): T | undefined;\nexport declare function cookie<T>(name: string, schema: InputSchema<T>): T | undefined;\nexport { safeValidate, untrusted } from 'pledgestack-shared';\n`);
  const main = join(root, '.stubs', 'pledgestack.d.ts');
  writeFileSync(main, `export type { PageInputProps } from 'pledgestack-shared';\n`);
  const types = join(REPO, 'packages/kit/node_modules/@types');
  const program = ts.createProgram(files.map((f) => join(root, f)), {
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
      'pledgestack/kit/guard-fields': [join(REPO, 'packages/kit/src/guard-fields.ts')],
      'pledgestack/sprout': [join(REPO, 'packages/client/src/sprouts.ts')],
      'pledgestack-shared/safe-html': [join(REPO, 'packages/shared/src/safe-html.ts')],
      'pledgestack-shared/pledge': [join(REPO, 'packages/shared/src/pledge.ts')],
      'pledgestack-shared/access-evidence': [join(REPO, 'packages/shared/src/access-evidence.ts')],
      'pledgestack-shared/tenant': [join(REPO, 'packages/shared/src/tenant.ts')],
      'pledgestack-shared/limited-body': [join(REPO, 'packages/shared/src/limited-body.ts')],
      'pledgestack/auth': [join(REPO, 'packages/auth/src/index.ts')],
      'pledgestack/server': [stub],
      pledgestack: [main],
      'pledgestack/client': [join(REPO, 'packages/client/src/index.ts')],
      'pledgestack-shared': [join(REPO, 'packages/shared/src/index.ts')],
      vitest: [join(REPO, 'node_modules/vitest/dist/index.d.ts')],
      react: [join(types, 'react/index.d.ts')],
      'react/jsx-runtime': [join(types, 'react/jsx-runtime.d.ts')],
    },
  });
  return ts.getPreEmitDiagnostics(program)
    .filter((d) => d.file && d.file.fileName.startsWith(root.replace(/\\/g, '/')))
    .map((d) => `${d.file!.fileName.slice(root.length)}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
}

describe('pledge add resource (ROADMAP goal 81)', () => {
  it('parses field specs', () => {
    expect(parseFieldSpec('email:email:pii')).toEqual({ name: 'email', type: 'email', optional: false, pii: true });
    expect(parseFieldSpec('total:money:USD')).toMatchObject({ type: 'money', currency: 'USD' });
    expect(parseFieldSpec('status:enum:open|paid')).toMatchObject({ type: 'enum', values: ['open', 'paid'] });
    expect(parseFieldSpec('notes?:text')).toMatchObject({ optional: true });
    expect(() => parseFieldSpec('id:string')).toThrow(/reserved/);
    expect(() => parseFieldSpec('x:float')).toThrow(/unknown field type/);
    expect(() => parseFieldSpec('Bad:string')).toThrow(/snake_case/);
    expect(() => parseFieldSpec("status:enum:a'b")).toThrow(/values/);
  });

  it('scaffolds schema, migration, list/detail/new/edit pages, actions, API routes, permissions and tests (ROADMAP-2 goal 167)', () => {
    const files = generateResource('orders', ['customer:string', 'email:email:pii', 'total:money:EUR', 'status:enum:open|paid|refunded', 'notes?:text'], {
      existing: ['migrations/0001_init.sql'],
    });
    const byPath = Object.fromEntries(files.map((f) => [f.path, f.contents]));
    expect(Object.keys(byPath).sort()).toEqual([
      'app/api/orders/[id]/route.ts', 'app/api/orders/route.ts', 'app/lib/app-context.ts', 'app/lib/session.ts', 'app/orders/[id]/edit/page.tsx',
      'app/orders/[id]/page.tsx', 'app/orders/actions.ts', 'app/orders/new/page.tsx', 'app/orders/page.tsx', 'app/orders/permissions.ts',
      'app/orders/schema.ts', 'app/orders/table.ts', 'migrations/0002_create_orders.sql', 'tests/orders.test.ts',
    ]);
    expect(byPath['app/orders/actions.ts']).toContain("export const updateOrder = (id: string) => action(");
    expect(byPath['app/orders/actions.ts']).toContain("permission: 'orders.delete'");
    expect(byPath['app/orders/[id]/page.tsx']).toContain('.get(ctx.tenant, params.id)');
    expect(byPath['app/orders/[id]/edit/page.tsx']).toContain('<Form action={`/api/orders/${row.id}`} schema={Order} values={row}');
    expect(byPath['app/api/orders/[id]/route.ts']).toContain("safeValidate(f.enum(['delete']), untrusted(sent, 'text'))");
    expect(byPath['tests/orders.test.ts']).toContain("const sample = { customer: 'Sample customer', email: 'sample@example.com', total: '12.50', status: 'open' };");
    expect(byPath['app/orders/schema.ts']).toContain("export const Order = defineSchema('orders'");
    expect(byPath['app/orders/schema.ts']).toContain("email: f.email().pii(),");
    expect(byPath['app/orders/schema.ts']).toContain("total: f.money('EUR'),");
    expect(byPath['app/orders/schema.ts']).toContain("{ tenantColumn: 'tenant_id' }");
    expect(byPath['app/orders/permissions.ts']).toContain("permissions: ['orders.read', 'orders.create', 'orders.update', 'orders.delete']");
    expect(byPath['app/orders/page.tsx']).toContain("ordersPermissions.assert(ctx.user, 'orders.read')");
    expect(byPath['app/orders/page.tsx']).toContain('<DataTable');
    expect(byPath['app/orders/new/page.tsx']).toContain('<Form action="/api/orders" schema={Order}');
    expect(byPath['app/orders/table.ts']).toContain("searchFields = ['customer', 'notes']"); // PII (email) is not searchable
    expect(byPath['migrations/0002_create_orders.sql']).toContain('"total" BIGINT NOT NULL');
    expect(byPath['migrations/0002_create_orders.sql']).toContain('"notes" TEXT\n);');
    expect(byPath['app/lib/session.ts']).toContain(STUB_MARKER);
    expect(() => generateResource('Orders')).toThrow(/snake_case/);
    expect(() => generateResource('orders', ['a:string', 'a:int'])).toThrow(/duplicate/);
  });

  it('writes into a project and the generated code type-checks against pledgestack/kit', () => {
    const root = tempProject();
    const files = generateResource('invoices', ['customer:string', 'total:money:EUR', 'paid:boolean', 'due_on?:date', 'status:enum:draft|sent']);
    const { written } = writeGenerated(root, files);
    expect(written).toHaveLength(files.length);
    const diagnostics = typecheck(root, files.filter((f) => /\.tsx?$/.test(f.path)).map((f) => f.path));
    expect(diagnostics).toEqual([]);
  }, 60_000);

  it('never overwrites existing code, but replaces stubs; refuses paths outside the project', () => {
    const root = tempProject();
    mkdirSync(join(root, 'app/orders'), { recursive: true });
    writeFileSync(join(root, 'app/orders/schema.ts'), '// mine');
    const first = writeGenerated(root, generateResource('orders'));
    expect(first.skipped).toEqual(['app/orders/schema.ts']);
    expect(readFileSync(join(root, 'app/orders/schema.ts'), 'utf8')).toBe('// mine');
    // `pledge add auth` replaces the session stub with the real lookup.
    const auth = writeGenerated(root, generateAuth());
    expect(auth.written).toContain('app/lib/session.ts');
    expect(readFileSync(join(root, 'app/lib/session.ts'), 'utf8')).toContain('verifySessionAsync');
    expect(() => writeGenerated(root, [{ path: '../escape.ts', contents: '' }])).toThrow(/outside/);
  });

  it('CLI entry numbers migrations after the existing ones', () => {
    const root = tempProject();
    mkdirSync(join(root, 'migrations'));
    writeFileSync(join(root, 'migrations/0007_old.sql'), '');
    expect(addCommand(['resource', 'tickets', 'title:string'], { cwd: root })).toBe(0);
    expect(existsSync(join(root, 'migrations/0008_create_tickets.sql'))).toBe(true);
    expect(addCommand(['resource'], { cwd: root })).toBe(1);
    expect(addCommand(['bogus'], { cwd: root })).toBe(1);
    expect(nextMigrationId([], 'x')).toBe('0001_x');
  });
});

/** ROADMAP-5 goal 526: `npm run lint` of an app has nothing to say about code `pledge add` wrote. */
describe('generated code passes the recommended lint rules', () => {
  it.each([
    ['resource', () => generateResource('invoices', ['customer:string', 'total:money:EUR'])],
    ['auth', () => generateAuth()],
    ['payments', () => generatePayments()],
  ])('pledge add %s', (_name, generate) => {
    const linter = new Linter();
    const problems = generate().filter((f) => /\.tsx?$/.test(f.path)).flatMap((f) => linter.verify(
      f.contents,
      [{ files: ['**/*.{ts,tsx}'], languageOptions: { parser: tseslint.parser as never } }, ...pledge.configs.recommended],
      { filename: f.path },
    ).map((m) => `${f.path}:${m.line} ${m.message}`));
    expect(problems).toEqual([]);
  });
});

describe('pledge add auth / payments (ROADMAP goal 82)', () => {
  it('auth: defineAuth presets, users table, a hardened login with lockout, session lookup', () => {
    const files = generateAuth({ existing: ['migrations/0001_create_orders.sql'] });
    const byPath = Object.fromEntries(files.map((f) => [f.path, f.contents]));
    expect(byPath['app/lib/auth.ts']).toMatch(/defineAuth\(\{[\s\S]*mfa: true,[\s\S]*passkeys: true,[\s\S]*passwordReset/);
    // action() checks CSRF; protect: 'strict' adds the form token, honeypot, timing, proof of work and limits.
    expect(byPath['app/lib/login.ts']).toContain("action(\n  { name: 'auth.login', input: Login, protect: 'strict' }");
    expect(byPath['app/lib/login.ts']).toContain('lockout?.recordFailure');
    expect(byPath['app/lib/login.ts']).toContain('DUMMY_HASH');
    expect(byPath['app/api/auth/login/route.ts']).toContain('signIn.handleRequest(request, { ip: clientIp() })');
    expect(byPath['app/login/page.tsx']).toContain('signIn.issueGuard({ csrfToken: csrf, ip: clientIp() })');
    expect(byPath['app/login/page.tsx']).toContain('<GuardFields guard={guard} grow="load" />');
    expect(byPath['migrations/0002_create_users.sql']).toContain('"email" TEXT NOT NULL UNIQUE');
    expect(byPath['app/lib/session.ts']).not.toContain(STUB_MARKER);
  });

  it('auth: stops, writes nothing and says what is missing when a file it needs is something else', () => {
    const root = tempProject();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mkdirSync(join(root, 'app/lib'), { recursive: true });
    mkdirSync(join(root, 'migrations'));
    writeFileSync(join(root, 'app/lib/session.ts'), "export const session = { store: 'memory' };\r\n");
    writeFileSync(join(root, 'migrations/0001_people.sql'), 'create table Users (id TEXT);');
    expect(addCommand(['auth'], { cwd: root })).toBe(1);
    const said = error.mock.calls.flat().join('\n');
    error.mockRestore();
    expect(said).toContain('Nothing was written');
    expect(said).toMatch(/app\/lib\/session\.ts exists and does not export SessionUser, getSessionUser/);
    expect(said).toMatch(/migrations\/0001_people\.sql already makes a table "users"/);
    expect(existsSync(join(root, 'app/login'))).toBe(false);
    expect(readdirSync(join(root, 'migrations'))).toEqual(['0001_people.sql']);
    // A file of your own that has the names it needs is kept, and used.
    const mine = 'export interface SessionUser { id: string; role: string; tenantId: string }\nexport async function getSessionUser(): Promise<SessionUser | null> { return null; }\n';
    writeFileSync(join(root, 'app/lib/session.ts'), mine);
    rmSync(join(root, 'migrations/0001_people.sql'));
    expect(addCommand(['auth'], { cwd: root })).toBe(0);
    expect(readFileSync(join(root, 'app/lib/session.ts'), 'utf8')).toBe(mine);
  });

  it('auth: a second run adds no second migration', () => {
    const root = tempProject();
    for (let i = 0; i < 2; i++) expect(addCommand(['auth'], { cwd: root })).toBe(0);
    expect(readdirSync(join(root, 'migrations'))).toEqual(['0001_create_users.sql']);
  });

  it('auth: takes the roles of the app, and one <main> per page', () => {
    const root = tempProject();
    mkdirSync(join(root, 'app'));
    writeFileSync(join(root, 'app/layout.tsx'), 'export default ({ children }) => <html><body><main id="main">{children}</main></body></html>;');
    expect(addCommand(['auth', 'staff', 'client_admin', 'member'], { cwd: root })).toBe(0);
    expect(readFileSync(join(root, 'app/lib/users.ts'), 'utf8')).toContain("f.enum(['staff', 'client_admin', 'member'] as const).default('member')");
    expect(readFileSync(join(root, 'tools/create-user.mjs'), 'utf8')).toContain("const ROLES = ['staff', 'client_admin', 'member'];");
    expect(readFileSync(join(root, 'app/login/page.tsx'), 'utf8')).not.toContain('<main');
    expect(generateAuth().find((f) => f.path === 'app/login/page.tsx')!.contents).toContain('<main id="main"');
    for (const bad of [['Admin'], ["a'b"], ['admin', 'admin']]) expect(() => generateAuth({ roles: bad })).toThrow(/role/);
  });

  it('auth: replaces the placeholder for the names of accounts', () => {
    const root = tempProject();
    mkdirSync(join(root, 'app/lib'), { recursive: true });
    const file = join(root, 'app/lib/accounts.ts');
    writeFileSync(file, readFileSync(new URL('../../../create-pledge-app/templates/dashboard/app/lib/accounts.ts', import.meta.url)));
    expect(addCommand(['auth'], { cwd: root })).toBe(0);
    const made = readFileSync(file, 'utf8');
    expect(made).not.toContain('pledge:stub');
    // Only accounts of the tenant that asks.
    expect(made).toContain('WHERE tenant_id = ${tenantId} AND id IN');
  });

  it('resource: pages have a title, one <main>, and the list leads to each row', () => {
    const page = (path: string, opts = {}, fields = ['number:string', 'total:money']) => generateResource('invoice', fields, opts).find((f) => f.path === `app/invoice/${path}page.tsx`)!.contents;
    for (const [path, title] of [['', 'Invoice'], ['new/', 'New invoice'], ['[id]/', 'Invoice'], ['[id]/edit/', 'Edit invoice']]) {
      expect(page(path)).toContain(`export const metadata = { title: '${title}' };`);
      expect(page(path).match(/<main[\s>]/g)).toHaveLength(1);
      expect(page(path, { mainInLayout: true })).not.toContain('<main');
    }
    expect(page('')).toContain("c.key === 'number' ? { ...c, render:");
    expect(page('')).toContain('<a href={`/invoice/${String(row.id)}`}>{String(row.number || \'Open\')}</a>');
    // The day that was stored, whatever the time zone of the server.
    expect(page('[id]/', {}, ['due:date'])).toContain('<dd>{row.due?.toISOString().slice(0, 10)}</dd>');
    // An amount or a day says too little for a link.
    expect(page('', {}, ['total:money', 'due:date'])).toContain("[...columns, { key: 'id', label: 'Details'");
  });

  /** What the command prints. */
  const printed = (args: string[], root: string) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(addCommand(args, { cwd: root })).toBe(0);
      return log.mock.calls.join('\n');
    } finally {
      log.mockRestore();
    }
  };

  it('says which grant the database needs in production, unless the app has it', () => {
    const lacks = ["export default { capabilities: { defaultApp: ['db', 'env'] } };", "export default {\n  // capabilities: { defaultApp: ['fs:write:./data'] },\n};", "export default { capabilities: { defaultApp: ['fs:write:./public'] } };", 'export default {};'];
    const has = ["export default { capabilities: { defaultApp: ['db', 'fs:write:./data'] } };", 'export default { capabilities: { defaultApp: ["fs:write:data/"] } };', "export default { capabilities: { defaultApp: ['fs'] } };"];
    for (const what of [['auth'], ['resource', 'orders', 'name:string']]) {
      for (const [configs, told] of [[lacks, true], [has, false]] as const) {
        for (const config of configs) {
          const root = tempProject();
          writeFileSync(join(root, 'pledge.config.ts'), config);
          expect(grantsDataFolder(root)).toBe(!told);
          expect(printed(what, root).includes("add 'fs:write:./data' to capabilities.defaultApp"), config).toBe(told);
        }
      }
    }
    expect(printed(['auth'], tempProject())).toContain('Node 22.13 or later');
  });

  it('resource: says how to add the pages to the menu, and that they need a sign-in', () => {
    const root = tempProject();
    const before = printed(['resource', 'invoice', 'number:string'], root);
    expect(before).toContain('<a href="/invoice">Invoice</a>');
    expect(before).toContain('pledge add auth');
    printed(['auth'], root);
    expect(printed(['resource', 'orders', 'name:string'], root)).not.toContain('until people can sign in');
  });

  it('the generated getDb() tries again after a failure', async () => {
    const root = tempProject();
    writeGenerated(root, generateAuth());
    // The compiled file, with stand-ins for what it imports.
    const code = ts.transpileModule(readFileSync(join(root, 'app/lib/app-context.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const modules = join(root, 'node_modules/pledgestack');
    mkdirSync(modules, { recursive: true });
    writeFileSync(join(root, 'app-context.cjs'), code);
    writeFileSync(join(root, 'session.js'), '');
    writeFileSync(join(modules, 'server.js'), '');
    writeFileSync(join(modules, 'kit.js'), "exports.opened = [];\nexports.openSqlite = async (path) => { exports.opened.push(path); if (exports.opened.length === 1) throw new Error('refused'); return 'db'; };");
    const load = createRequire(join(root, 'app-context.cjs'));
    const { getDb } = load('./app-context.cjs') as { getDb(): Promise<unknown> };
    vi.stubEnv('SQLITE_PATH', '');
    await expect(getDb()).rejects.toThrow('refused');
    expect(await Promise.all([getDb(), getDb()])).toEqual(['db', 'db']);
    expect((load('pledgestack/kit') as { opened: string[] }).opened).toEqual(['data/app.db', 'data/app.db']);
    vi.unstubAllEnvs();
  });

  describe('tools/create-user.mjs', () => {
    /** The tool as it runs in an app: `pledgestack` is this workspace's build of it. */
    const withTool = (membersSql?: string) => {
      const root = tempProject();
      if (membersSql) {
        mkdirSync(join(root, 'migrations'));
        writeFileSync(join(root, 'migrations/0001_create_members.sql'), membersSql);
      }
      printed(['auth'], root);
      const kit = pathToFileURL(join(REPO, 'packages/kit/dist/index.js')).href;
      const auth = pathToFileURL(join(REPO, 'packages/auth/dist/index.js')).href;
      const tool = join(root, 'tools/create-user.mjs');
      writeFileSync(tool, readFileSync(tool, 'utf8').replace("'pledgestack/auth'", `'${auth}'`).replace("'pledgestack/kit'", `'${kit}'`));
      return { root, run: (args: string[], node: string[] = []) => spawnSync(process.execPath, [...node, 'tools/create-user.mjs', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, SQLITE_PATH: '', NODE_OPTIONS: '' } }) };
    };
    const MEMBERS = 'CREATE TABLE IF NOT EXISTS "members" (\n  "tenant_id" TEXT NOT NULL,\n  "id" TEXT PRIMARY KEY,\n  "name" TEXT NOT NULL,\n  "role" TEXT NOT NULL\n);\n';

    it('moves an existing account in the members table too, and says that a restart ends its sessions', async () => {
      const { openSqlite, sql } = await import('pledgestack/kit');
      const { root, run } = withTool(MEMBERS);
      const first = run(['Ada@example.com', 'admin', 'acme']);
      expect(first.stdout, first.stderr).toMatch(/^ada@example\.com is admin of acme in data\/app\.db, password: \S+\n$/);
      const file = join(root, 'data/app.db');
      let db = await openSqlite(file);
      const [{ id }] = await db.query<{ id: string }>(sql`SELECT id FROM users`);
      await db.execute(sql`INSERT INTO members (tenant_id, id, name, role) VALUES ('acme', ${id}, 'Ada', 'admin'), ('acme', 'other', 'Bob', 'admin')`);
      await db.close?.();

      const again = run(['ada@example.com', 'viewer', 'globex']);
      expect(again.stdout, again.stderr).toContain('restart the app now');
      db = await openSqlite(file);
      expect(await db.query(sql`SELECT id, role, tenant_id FROM members ORDER BY name`)).toEqual([{ id, role: 'viewer', tenant_id: 'globex' }, { id: 'other', role: 'admin', tenant_id: 'acme' }]);
      expect(await db.query(sql`SELECT id, role, tenant_id FROM users`)).toEqual([{ id, role: 'viewer', tenant_id: 'globex' }]);
      await db.close?.();
    }, 60_000);

    it('leaves the members table alone where there is none with a role', () => {
      for (const own of [undefined, 'CREATE TABLE members (id TEXT PRIMARY KEY, club TEXT);']) {
        const { root } = withTool(own);
        expect(readFileSync(join(root, 'tools/create-user.mjs'), 'utf8')).not.toContain('UPDATE members');
      }
    });

    it('names the Node version it needs, without a stack trace', () => {
      const r = withTool().run(['ada@example.com', 'admin', 'acme'], ['--no-experimental-sqlite']);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('built into Node 22.13 and later');
      expect(r.stderr).not.toContain('    at ');
    }, 30_000);
  });

  it('auth: no top-level await, and the login page ships only the guard sprout (strict builds, registry bundles)', () => {
    const byPath = Object.fromEntries(generateAuth().map((f) => [f.path, f.contents]));
    // A top-level await in a shared server module left `auth` undefined in the
    // login route of a pledgepack build (found by docs/tutorial).
    for (const path of ['app/lib/auth.ts', 'app/lib/session.ts', 'app/lib/login.ts', 'app/api/auth/login/route.ts', 'app/api/auth/logout/route.ts']) {
      expect(byPath[path], path).not.toMatch(/^\S.*\bawait\b/m);
    }
    expect(byPath['app/lib/auth.ts']).toContain('export function getAuth(): Promise<ResolvedAuth>');
    // Without it the login route became a client route and a strict build refused
    // the server-only env reads it reaches (PP-SEC-002).
    expect(byPath['app/login/page.tsx']).toContain("export const hydration = 'islands';");
    // A vanilla sprout: the sign-in page loads no React.
    expect(byPath['app/login/GuardFields.sprout.ts']).toContain("vanillaSprout('GuardFields', guardFields)");
    expect(byPath['app/login/GuardFields.sprout.ts']).not.toMatch(/from '(?:react|@pledgestack\/kit\/react|pledgestack\/client)'/);
  });

  it('payments: Money totals, provider-agnostic checkout action and a verified idempotent webhook', () => {
    const files = generatePayments({ currency: 'USD' });
    const byPath = Object.fromEntries(files.map((f) => [f.path, f.contents]));
    expect(byPath['app/lib/payments.ts']).toContain("amount: f.money('USD')");
    expect(byPath['app/lib/payments.ts']).toContain('export interface PaymentProvider');
    expect(byPath['app/api/checkout/route.ts']).toContain("action({ name: 'checkout.start', input: Checkout }");
    expect(byPath['app/api/checkout/route.ts']).toContain('the client sends SKUs and quantities, never prices');
    expect(byPath['app/api/webhooks/payments/route.ts']).toContain("webhook<{ type?: string; data?: unknown }>('stripe'");
    // PJK-12: webhook() throws on an empty secret, so it must not run at import time.
    const route = byPath['app/api/webhooks/payments/route.ts']!;
    expect(route).not.toMatch(/^const handler = webhook/m);
    expect(route.indexOf('if (!secret) return new Response')).toBeLessThan(route.indexOf('handler ??= webhook'));
    expect(route).not.toContain("?? ''");
    expect(generatePayments({ provider: 'generic' }).find((f) => f.path.endsWith('payments/route.ts'))!.contents).toContain("'generic'");
    expect(() => generatePayments({ currency: 'usd' })).toThrow(/ISO/);
  });

  it('generated auth and payments code type-checks', () => {
    const root = tempProject();
    const files = [...generateAuth(), ...generatePayments()];
    writeGenerated(root, files);
    const ts = [...new Set(files.filter((f) => /\.tsx?$/.test(f.path)).map((f) => f.path))];
    expect(typecheck(root, ts)).toEqual([]);
  }, 60_000);
});
