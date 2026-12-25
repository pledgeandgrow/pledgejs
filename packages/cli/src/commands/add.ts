/**
 * `pledge add resource <name> [field:type…] | auth | payments`
 * (ROADMAP goals 81, 82).
 *
 * The generators are pure functions returning `{ path, contents }` files;
 * `writeGenerated` writes them without overwriting anything except files
 * still carrying the `pledge:stub` marker (placeholders a later generator is
 * meant to replace). Generated code uses `pledgestack/kit`.
 */

import { formatAddonCatalog } from './addon-catalog';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

export interface GeneratedFile {
  path: string;
  contents: string;
}

export const STUB_MARKER = 'pledge:stub';

type FieldType = 'string' | 'text' | 'email' | 'url' | 'int' | 'number' | 'boolean' | 'date' | 'money' | 'enum';

export interface FieldSpec {
  name: string;
  type: FieldType;
  optional: boolean;
  pii: boolean;
  currency?: string;
  values?: string[];
}

const IDENT_RE = /^[a-z][a-z0-9_]{0,40}$/;
const TYPES: readonly FieldType[] = ['string', 'text', 'email', 'url', 'int', 'number', 'boolean', 'date', 'money', 'enum'];

/**
 * Parses `name:type[:arg][:pii]` with an optional `?` suffix on the name:
 * `title:string`, `email:email:pii`, `total:money:EUR`,
 * `status:enum:open|paid|void`, `notes?:text`.
 */
export function parseFieldSpec(spec: string): FieldSpec {
  const parts = spec.split(':');
  let name = parts[0] ?? '';
  const optional = name.endsWith('?');
  if (optional) name = name.slice(0, -1);
  if (!IDENT_RE.test(name) || name === 'id' || name === 'tenant_id') throw new Error(`invalid field name in "${spec}" (lowercase snake_case; id/tenant_id are reserved)`);
  const type = (parts[1] ?? 'string') as FieldType;
  if (!TYPES.includes(type)) throw new Error(`unknown field type "${type}" in "${spec}" (one of ${TYPES.join(', ')})`);
  const rest = parts.slice(2);
  const pii = rest.includes('pii');
  const args = rest.filter((r) => r !== 'pii');
  const field: FieldSpec = { name, type, optional, pii };
  if (type === 'money') {
    field.currency = args[0] ?? 'EUR';
    if (!/^[A-Z]{3}$/.test(field.currency)) throw new Error(`money field "${name}" needs an ISO currency code, e.g. ${name}:money:EUR`);
  }
  if (type === 'enum') {
    field.values = (args[0] ?? '').split('|').filter(Boolean);
    if (field.values.length === 0 || !field.values.every((v) => /^[a-z0-9_-]{1,40}$/.test(v))) {
      throw new Error(`enum field "${name}" needs values, e.g. ${name}:enum:open|paid`);
    }
  }
  return field;
}

function pascal(s: string): string {
  return s.split('_').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
}

function camel(s: string): string {
  const p = pascal(s);
  return p[0].toLowerCase() + p.slice(1);
}

function singular(s: string): string {
  if (s.endsWith('ies')) return `${s.slice(0, -3)}y`;
  if (/(ss|us)$/.test(s)) return s;
  if (s.endsWith('s')) return s.slice(0, -1);
  return s;
}

function humanize(s: string): string {
  const h = s.replace(/_/g, ' ');
  return h[0].toUpperCase() + h.slice(1);
}

function fieldExpr(f: FieldSpec): string {
  let e: string;
  switch (f.type) {
    case 'money': e = `f.money('${f.currency}')`; break;
    case 'enum': e = `f.enum([${f.values!.map((v) => `'${v}'`).join(', ')}] as const)`; break;
    default: e = `f.${f.type}()`;
  }
  if (f.pii) e += '.pii()';
  if (f.optional) e += '.optional()';
  return e;
}

/** A valid sample value (as TS source) for generated tests. */
function sampleValue(f: FieldSpec, variant = 0): string {
  switch (f.type) {
    case 'string': case 'text': return `'${variant ? 'Updated' : 'Sample'} ${humanize(f.name).toLowerCase()}'`;
    case 'email': return `'${variant ? 'updated' : 'sample'}@example.com'`;
    case 'url': return `'https://example.com/${variant ? 'updated' : 'sample'}'`;
    case 'enum': return `'${f.values![variant % f.values!.length]}'`;
    case 'int': return String(3 + variant);
    case 'number': return String(1.5 + variant);
    case 'boolean': return variant ? 'false' : 'true';
    case 'money': return `'${12 + variant}.50'`;
    case 'date': return `'2026-01-${15 + variant}'`;
  }
}

const SQL_TYPES: Record<FieldType, string> = {
  string: 'TEXT', text: 'TEXT', email: 'TEXT', url: 'TEXT', enum: 'TEXT',
  int: 'BIGINT', money: 'BIGINT', number: 'DOUBLE PRECISION', boolean: 'BOOLEAN', date: 'TIMESTAMPTZ',
};

/** Portable (SQLite + Postgres) CREATE TABLE for a tenant-scoped resource. */
function createTableSql(table: string, fields: FieldSpec[]): string {
  const cols = [
    '  "tenant_id" TEXT NOT NULL',
    '  "id" TEXT PRIMARY KEY',
    ...fields.map((f) => `  "${f.name}" ${SQL_TYPES[f.type]}${f.optional ? '' : ' NOT NULL'}`),
  ];
  return `CREATE TABLE IF NOT EXISTS "${table}" (\n${cols.join(',\n')}\n);\nCREATE INDEX IF NOT EXISTS "${table}_tenant_idx" ON "${table}" ("tenant_id");\n`;
}

/** Next migration id after the existing `NNNN_*.sql` files. */
export function nextMigrationId(existing: readonly string[], slug: string): string {
  const max = existing
    .map((f) => /^(\d{4,})_/.exec(f.split('/').pop() ?? '')?.[1])
    .filter((n): n is string => !!n)
    .reduce((m, n) => Math.max(m, Number(n)), 0);
  return `${String(max + 1).padStart(4, '0')}_${slug}`;
}

export interface GenerateOptions {
  /** The root layout already draws `<main>`, so a page must not nest another. */
  mainInLayout?: boolean;
  /** App directory (default `app`). */
  appDir?: string;
  /** Existing project files (relative, `/`-separated) — used to number migrations. */
  existing?: readonly string[];
}

/** What the generated getDb() needs in production: its database is data/app.db. */
const DATA_GRANT = 'fs:write:./data';

/**
 * Whether the app may write in data/ (`pledge start` refuses it otherwise).
 * Read as text: a capability is a plain string in the config file.
 */
export function grantsDataFolder(root: string): boolean {
  return ['pledgestack.config.ts', 'pledgestack.config.js', 'pledge.config.ts', 'pledge.config.js', 'pledge.config.mjs']
    .map((f) => join(root, f))
    .filter((f) => existsSync(f))
    .some((f) => /^(?![ \t]*(?:\/\/|\*)).*(['"`])fs(?::write(?::(?:\.\/)?data\/?)?)?\1/m.test(readFileSync(f, 'utf8')));
}

/** Shared helpers every generator relies on; written only when missing. */
function appContextFiles(appDir: string): GeneratedFile[] {
  return [
    {
      path: `${appDir}/lib/app-context.ts`,
      contents: `import { csrfToken as issueFormCsrfToken } from 'pledgestack/server';
import { openSqlite, tenantScope, UnauthorizedError, type Database, type TenantScope } from 'pledgestack/kit';
import { getSessionUser, type SessionUser } from './session';

let db: Promise<Database> | undefined;

/**
 * The app database. SQLite file by default; use openPostgres(process.env.DATABASE_URL!) in production.
 * \`pledge start\` may write in data/ because pledge.config.ts grants '${DATA_GRANT}'.
 */
export function getDb(): Promise<Database> {
  // Opening it failed: the next request tries again.
  db ??= openSqlite(process.env.SQLITE_PATH || 'data/app.db').catch((e) => { db = undefined; throw e; });
  return db;
}

export interface AppContext {
  user: SessionUser;
  tenant: TenantScope;
}

/** The signed-in user and their tenant scope; throws 401 when signed out. */
export async function requireContext(): Promise<AppContext> {
  const user = await getSessionUser();
  if (!user) throw new UnauthorizedError();
  return { user, tenant: tenantScope(user.tenantId) };
}

/** CSRF token for <Form>: reuses the request's cookie or issues a new one. */
export async function csrfToken(): Promise<string> {
  // __Host-pledge_csrf on https and in production, __pledge_csrf on plain-HTTP dev.
  return issueFormCsrfToken();
}
`,
    },
    {
      path: `${appDir}/lib/session.ts`,
      contents: `// ${STUB_MARKER} — replaced by \`pledge add auth\`.
export interface SessionUser {
  id: string;
  role: string;
  tenantId: string;
}

/** Returns the signed-in user. Stub: nobody is signed in until auth is added. */
export async function getSessionUser(): Promise<SessionUser | null> {
  return null;
}
`,
    },
  ];
}

/**
 * `pledge add resource <name> [fields…]` — schema, migration, list / detail /
 * new / edit pages, create / update / delete actions, API routes,
 * permissions and a test file (ROADMAP goal 81, ROADMAP-2 goal 167).
 */
export function generateResource(name: string, fieldSpecs: readonly string[] = [], opts: GenerateOptions = {}): GeneratedFile[] {
  if (!IDENT_RE.test(name)) throw new Error(`resource name must be lowercase snake_case (e.g. orders): ${JSON.stringify(name)}`);
  const appDir = (opts.appDir ?? 'app').replace(/\/+$/, '');
  const fields = (fieldSpecs.length ? fieldSpecs : ['name:string']).map(parseFieldSpec);
  const seen = new Set<string>();
  for (const f of fields) {
    if (seen.has(f.name)) throw new Error(`duplicate field ${f.name}`);
    seen.add(f.name);
  }
  const Model = pascal(singular(name));
  const perms = `${camel(name)}Permissions`;
  const table = `${camel(name)}Table`;
  const p = (action: string) => `${name}.${action}`;
  const textFields = fields.filter((f) => ['string', 'text', 'email', 'url'].includes(f.type) && !f.pii).map((f) => f.name);
  const sortable = fields.filter((f) => f.type !== 'text' && f.type !== 'boolean').map((f) => f.name);
  const sortList = (sortable.length ? sortable : [fields[0].name]).map((s) => `'${s}'`).join(', ');
  const columns = fields
    .filter((f) => f.type !== 'text')
    .map((f) => `  { key: '${f.name}', label: '${humanize(f.name)}'${sortable.includes(f.name) ? ', sortable: true' : ''} },`)
    .join('\n');
  const migration = nextMigrationId(opts.existing ?? [], `create_${name}`);
  const label = humanize(singular(name)).toLowerCase();
  const first = fields[0];
  const [open, close] = opts.mainInLayout ? ['<>', '</>'] : ['<main id="main" tabIndex={-1}>', '</main>'];
  // The column that leads to the page of a row: one that reads well as a link, else a column of its own.
  const link = fields.find((f) => ['string', 'email', 'url', 'int', 'number', 'enum'].includes(f.type));
  const linkCell = `render: (row: Record<string, unknown>) => <a href={\`/${name}/\${String(row.id)}\`}>${link ? `{String(row.${link.name} || 'Open')}` : 'Open'}</a>`;
  const linkedColumns = link
    ? `columns.map((c) => (c.key === '${link.name}' ? { ...c, ${linkCell} } : c))`
    : `[...columns, { key: 'id', label: 'Details', ${linkCell} }]`;
  const sample = fields.filter((f) => !f.optional).map((f) => `${f.name}: ${sampleValue(f)}`).join(', ');
  const idPattern = `^\\/api\\/${name}\\/([A-Za-z0-9-]{1,64})\\/?$`;

  return [
    ...appContextFiles(appDir),
    {
      path: `${appDir}/${name}/schema.ts`,
      contents: `import { defineSchema, f, type InferInput, type InferRow } from 'pledgestack/kit';

/** One schema: DB row, form fields, validation, API type and URL filters. */
export const ${Model} = defineSchema('${name}', {
  id: f.id(),
${fields.map((f) => `  ${f.name}: ${fieldExpr(f)},`).join('\n')}
}, { tenantColumn: 'tenant_id' });

export type ${Model}Row = InferRow<typeof ${Model}>;
export type ${Model}Input = InferInput<typeof ${Model}>;
`,
    },
    {
      path: `${appDir}/${name}/permissions.ts`,
      contents: `import { definePermissions } from 'pledgestack/kit';

export const ${perms} = definePermissions({
  permissions: ['${p('read')}', '${p('create')}', '${p('update')}', '${p('delete')}'],
  roles: {
    admin: ['${name}.*'],
    editor: ['${p('read')}', '${p('create')}', '${p('update')}'],
    viewer: ['${p('read')}'],
  },
});
`,
    },
    {
      path: `${appDir}/${name}/table.ts`,
      contents: `import { tableParams, type TableColumn } from 'pledgestack/kit';

/** Typed, validated URL state for the ${name} table (page, sort, dir, q, format). */
export const ${table} = tableParams([${sortList}] as const);

export const columns: TableColumn[] = [
${columns}
];

export const searchFields = [${textFields.map((t) => `'${t}'`).join(', ')}];
`,
    },
    {
      path: `${appDir}/${name}/actions.ts`,
      contents: `import { action, createRepository, HttpError } from 'pledgestack/kit';
import { getDb } from '../lib/app-context';
import { ${Model} } from './schema';
import { ${perms} } from './permissions';

async function repo() {
  return createRepository(await getDb(), ${Model});
}

/** Create: CSRF, permission, validation and audit are part of the definition. */
export const create${Model} = action(
  { name: '${p('create')}', input: ${Model}, permission: '${p('create')}', permissions: ${perms}, revalidate: ['${name}'] },
  async (input, ctx) => (await repo()).create(ctx.tenant!, input),
);

/** Update one ${label} (the id comes from the URL; another tenant's id is simply not found). */
export const update${Model} = (id: string) => action(
  { name: '${p('update')}', input: ${Model}, permission: '${p('update')}', permissions: ${perms}, revalidate: ['${name}'] },
  async (input, ctx) => {
    const row = await (await repo()).update(ctx.tenant!, id, input);
    if (!row) throw new HttpError(404, '${Model} not found');
    return row;
  },
);

export const delete${Model} = (id: string) => action(
  { name: '${p('delete')}', permission: '${p('delete')}', permissions: ${perms}, revalidate: ['${name}'] },
  async (_input, ctx) => {
    if (!(await (await repo()).remove(ctx.tenant!, id))) throw new HttpError(404, '${Model} not found');
    return { id, deleted: true };
  },
);
`,
    },
    {
      path: `${appDir}/api/${name}/route.ts`,
      contents: `import { createRepository, csvResponse, formResponse, httpErrorResponse, loadTable, toCsv } from 'pledgestack/kit';
import { getDb, requireContext } from '../../lib/app-context';
import { ${Model} } from '../../${name}/schema';
import { ${perms} } from '../../${name}/permissions';
import { columns, searchFields, ${table} } from '../../${name}/table';
import { create${Model} } from '../../${name}/actions';

/** JSON list (or CSV export with ?format=csv), tenant-scoped and permission-checked. */
export async function GET(request: Request) {
  try {
    const ctx = await requireContext();
    ${perms}.assert(ctx.user, '${p('read')}');
    const state = ${table}.parse(new URL(request.url).searchParams);
    const { rows, total } = await loadTable(createRepository(await getDb(), ${Model}), ctx.tenant, state, { searchFields });
    if (state.format === 'csv') return csvResponse(toCsv(columns, rows), '${name}.csv');
    return Response.json({ rows, total });
  } catch (e) {
    return httpErrorResponse(e);
  }
}

/** Form target: works as a plain HTML POST (303 redirect) and as an enhanced fetch (JSON). */
export async function POST(request: Request) {
  try {
    const ctx = await requireContext();
    const result = await create${Model}.handleRequest(request, ctx);
    return formResponse(result, request, { redirectTo: '/${name}' })
      ?? Response.redirect(new URL('/${name}/new?error=1', request.url), 303);
  } catch (e) {
    return httpErrorResponse(e);
  }
}
`,
    },
    {
      path: `${appDir}/${name}/page.tsx`,
      contents: `import { createRepository, loadTable } from 'pledgestack/kit';
import { DataTable } from 'pledgestack/kit/react';
import { getDb, requireContext } from '../lib/app-context';
import { ${Model} } from './schema';
import { ${perms} } from './permissions';
import { columns, searchFields, ${table} } from './table';

// Server-rendered: the table, links and forms work without client JS.
export const hydration = 'none';

export const metadata = { title: '${humanize(name)}' };

/** The first column that names a row leads to its page. */
const linked = ${linkedColumns};

export default async function ${pascal(name)}Page({ searchParams }: { searchParams: Record<string, string> }) {
  const ctx = await requireContext();
  ${perms}.assert(ctx.user, '${p('read')}');
  const state = ${table}.parse(searchParams);
  const { rows, total } = await loadTable(createRepository(await getDb(), ${Model}), ctx.tenant, state, { searchFields });
  return (
    ${open}
      <div className="page-head">
        <h1>${humanize(name)}</h1>
        {${perms}.can(ctx.user, '${p('create')}') && <a className="button primary" href="/${name}/new">New ${label}</a>}
      </div>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="${humanize(name)} table">
        <DataTable columns={linked} rows={rows} total={total} state={state} params={${table}} basePath="/${name}" exportPath="/api/${name}" rowKey="id" />
      </div>
    ${close}
  );
}
`,
    },
    {
      path: `${appDir}/${name}/new/page.tsx`,
      contents: `import { Form } from 'pledgestack/kit/react';
import { csrfToken, requireContext } from '../../lib/app-context';
import { ${Model} } from '../schema';
import { ${perms} } from '../permissions';

// Server-rendered: the table, links and forms work without client JS.
export const hydration = 'none';

export const metadata = { title: 'New ${label}' };

export default async function New${Model}Page() {
  const ctx = await requireContext();
  ${perms}.assert(ctx.user, '${p('create')}');
  return (
    ${open}
      <p><a href="/${name}">Back to ${humanize(name).toLowerCase()}</a></p>
      <h1>New ${label}</h1>
      <div className="panel">
        <Form action="/api/${name}" schema={${Model}} csrfToken={await csrfToken()} redirectTo="/${name}" submitLabel="Create" />
      </div>
    ${close}
  );
}
`,
    },
    {
      path: `${appDir}/${name}/[id]/page.tsx`,
      contents: `import type { PageInputProps } from 'pledgestack';
import { createRepository, defineSchema, f, HttpError } from 'pledgestack/kit';
import { csrfToken, getDb, requireContext } from '../../lib/app-context';
import { ${Model} } from '../schema';
import { ${perms} } from '../permissions';

// Server-rendered: the table, links and forms work without client JS.
export const hydration = 'none';

export const metadata = { title: '${humanize(singular(name))}' };

/** Checked before the page runs: params the schema refuses are a 404. */
export const input = { params: defineSchema('route_params', { id: f.string({ max: 64 }) }) };

export default async function ${Model}Page({ params }: PageInputProps<typeof input>) {
  const ctx = await requireContext();
  ${perms}.assert(ctx.user, '${p('read')}');
  // Tenant-scoped lookup: another tenant's id is simply not found.
  const row = await createRepository(await getDb(), ${Model}).get(ctx.tenant, params.id);
  if (!row) throw new HttpError(404, '${Model} not found');
  return (
    ${open}
      <p><a href="/${name}">Back to ${humanize(name).toLowerCase()}</a></p>
      <div className="page-head">
        <h1>${humanize(singular(name))}</h1>
        {${perms}.can(ctx.user, '${p('update')}') && <a className="button" href={\`/${name}/\${row.id}/edit\`}>Edit</a>}
      </div>
      <div className="panel">
        <dl className="details">
${fields.map((f) => `          <dt>${humanize(f.name)}</dt>\n          <dd>{${f.type === 'date' ? `row.${f.name}?.toISOString().slice(0, 10)` : `String(row.${f.name} ?? '')`}}</dd>`).join('\n')}
        </dl>
      </div>
      {${perms}.can(ctx.user, '${p('delete')}') && (
        <form method="post" action={\`/api/${name}/\${row.id}\`}>
          <input type="hidden" name="_csrf" value={await csrfToken()} />
          <input type="hidden" name="_intent" value="delete" />
          <button type="submit" className="button danger">Delete</button>
        </form>
      )}
    ${close}
  );
}
`,
    },
    {
      path: `${appDir}/${name}/[id]/edit/page.tsx`,
      contents: `import type { PageInputProps } from 'pledgestack';
import { createRepository, defineSchema, f, HttpError } from 'pledgestack/kit';
import { Form } from 'pledgestack/kit/react';
import { csrfToken, getDb, requireContext } from '../../../lib/app-context';
import { ${Model} } from '../../schema';
import { ${perms} } from '../../permissions';

// Server-rendered: the table, links and forms work without client JS.
export const hydration = 'none';

export const metadata = { title: 'Edit ${label}' };

/** Checked before the page runs: params the schema refuses are a 404. */
export const input = { params: defineSchema('route_params', { id: f.string({ max: 64 }) }) };

export default async function Edit${Model}Page({ params }: PageInputProps<typeof input>) {
  const ctx = await requireContext();
  ${perms}.assert(ctx.user, '${p('update')}');
  const row = await createRepository(await getDb(), ${Model}).get(ctx.tenant, params.id);
  if (!row) throw new HttpError(404, '${Model} not found');
  return (
    ${open}
      <p><a href={\`/${name}/\${row.id}\`}>Back to the ${label}</a></p>
      <h1>Edit ${label}</h1>
      <div className="panel">
        <Form action={\`/api/${name}/\${row.id}\`} schema={${Model}} values={row} csrfToken={await csrfToken()} redirectTo={\`/${name}/\${row.id}\`} submitLabel="Save" />
      </div>
    ${close}
  );
}
`,
    },
    {
      path: `${appDir}/api/${name}/[id]/route.ts`,
      contents: `import { createRepository, f, formResponse, HttpError, httpErrorResponse } from 'pledgestack/kit';
import { safeValidate, untrusted } from 'pledgestack/server';
import { getDb, requireContext } from '../../../lib/app-context';
import { ${Model} } from '../../../${name}/schema';
import { ${perms} } from '../../../${name}/permissions';
import { delete${Model}, update${Model} } from '../../../${name}/actions';

/** Route handlers receive only the Request: the id comes from the path. */
function idFrom(request: Request): string {
  const id = /${idPattern}/.exec(new URL(request.url).pathname)?.[1];
  if (!id) throw new HttpError(404, '${Model} not found');
  return id;
}

/** One ${label} as JSON, tenant-scoped and permission-checked. */
export async function GET(request: Request) {
  try {
    const ctx = await requireContext();
    ${perms}.assert(ctx.user, '${p('read')}');
    const row = await createRepository(await getDb(), ${Model}).get(ctx.tenant, idFrom(request));
    if (!row) throw new HttpError(404, '${Model} not found');
    return Response.json(row);
  } catch (e) {
    return httpErrorResponse(e);
  }
}

/** Edit form target (update), or delete with _intent=delete. Plain HTML POST or enhanced fetch. */
export async function POST(request: Request) {
  try {
    const ctx = await requireContext();
    const id = idFrom(request);
    const sent = new URL(request.url).searchParams.get('_intent') ?? (await request.clone().formData().catch(() => null))?.get('_intent');
    const intent = safeValidate(f.enum(['delete']), untrusted(sent, 'text'));
    if (intent.ok) {
      const result = await delete${Model}(id).handleRequest(request, ctx);
      return formResponse(result, request, { redirectTo: '/${name}' }) ?? Response.redirect(new URL(\`/${name}/\${id}?error=1\`, request.url), 303);
    }
    const result = await update${Model}(id).handleRequest(request, ctx);
    return formResponse(result, request, { redirectTo: \`/${name}/\${id}\` })
      ?? Response.redirect(new URL(\`/${name}/\${id}/edit?error=1\`, request.url), 303);
  } catch (e) {
    return httpErrorResponse(e);
  }
}
`,
    },
    {
      path: `migrations/${migration}.sql`,
      contents: createTableSql(name, fields),
    },
    {
      path: `tests/${name}.test.ts`,
      contents: `// Generated by \`pledge add resource ${name}\`. Run with: npx vitest run tests/${name}.test.ts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRepository, loadMigrations, runMigrations, tenantScope } from 'pledgestack/kit';
import { beforeAll, describe, expect, it } from 'vitest';

// A throwaway SQLite database for this test run (read lazily by getDb()).
process.env.SQLITE_PATH = join(mkdtempSync(join(tmpdir(), '${name}-test-')), 'test.db');

const { getDb } = await import('../${appDir}/lib/app-context');
const { ${Model} } = await import('../${appDir}/${name}/schema');
const { ${perms} } = await import('../${appDir}/${name}/permissions');
const { create${Model}, update${Model}, delete${Model} } = await import('../${appDir}/${name}/actions');

const sample = { ${sample} };
const admin = { id: 'u-admin', role: 'admin', tenantId: 'acme' };
const editor = { id: 'u-editor', role: 'editor', tenantId: 'acme' };
const viewer = { id: 'u-viewer', role: 'viewer', tenantId: 'acme' };
const outsider = { id: 'u-outsider', role: 'editor', tenantId: 'globex' };
const acme = tenantScope('acme');
const globex = tenantScope('globex');

beforeAll(async () => {
  await runMigrations(await getDb(), loadMigrations(fileURLToPath(new URL('../migrations', import.meta.url))));
});

describe('${name}', () => {
  it('schema accepts a valid ${label} and rejects an empty one', () => {
    expect(${Model}.parse(sample).ok).toBe(true);
    expect(${Model}.parse({}).ok).toBe(${fields.every((f) => f.optional) ? 'true' : 'false'});
  });

  it('permissions: viewers read, editors write, only admins delete', () => {
    expect(${perms}.can(viewer, '${p('read')}')).toBe(true);
    expect(${perms}.can(viewer, '${p('create')}')).toBe(false);
    expect(${perms}.can(editor, '${p('update')}')).toBe(true);
    expect(${perms}.can(editor, '${p('delete')}')).toBe(false);
    expect(${perms}.can(admin, '${p('delete')}')).toBe(true);
  });

  it('create, update and delete through the actions, tenant-scoped', async () => {
    expect(await create${Model}.run(sample, { user: viewer, tenant: acme })).toMatchObject({ ok: false, status: 403 });
    expect(await create${Model}.run({ ...sample, ${first.name}: undefined }, { user: editor, tenant: acme })).toMatchObject({ ok: ${first.optional ? 'true' : 'false'} });
    const created = await create${Model}.run(sample, { user: editor, tenant: acme });
    if (!created.ok) throw new Error(created.error);
    const id = created.data.id;
    const repo = createRepository(await getDb(), ${Model});
    expect(await repo.get(acme, id)).toMatchObject({ id });
    expect(await repo.get(globex, id)).toBeNull();

    const updated = await update${Model}(id).run({ ...sample, ${first.name}: ${sampleValue(first, 1)} }, { user: editor, tenant: acme });
    expect(updated.ok).toBe(true);
    expect(await update${Model}(id).run(sample, { user: outsider, tenant: globex })).toMatchObject({ ok: false, status: 404 });

    expect(await delete${Model}(id).run({}, { user: editor, tenant: acme })).toMatchObject({ ok: false, status: 403 });
    expect(await delete${Model}(id).run({}, { user: admin, tenant: acme })).toMatchObject({ ok: true });
    expect(await repo.get(acme, id)).toBeNull();
  });
});
`,
    },
  ];
}

export const DEFAULT_ROLES: readonly string[] = ['admin', 'editor', 'viewer'];

export interface AuthOptions extends GenerateOptions {
  /** Role names, the least powerful last: it is what an account without a role gets. */
  roles?: readonly string[];
  /** The app keeps a role and tenant per person in a table `members` too (the admin starter does). */
  membersTable?: boolean;
}

/** `pledge add auth [role…]` — defineAuth presets, users table, a hardened login form, logout, session lookup, a script for the first account. */
export function generateAuth(opts: AuthOptions = {}): GeneratedFile[] {
  const roles = opts.roles?.length ? opts.roles : DEFAULT_ROLES;
  for (const r of roles) if (!IDENT_RE.test(r)) throw new Error(`invalid role name "${r}" (lowercase snake_case)`);
  if (new Set(roles).size !== roles.length) throw new Error('a role is named twice');
  const roleList = roles.map((r) => `'${r}'`).join(', ');
  const [open, close] = opts.mainInLayout ? ['<div className="container">', '</div>'] : ['<main id="main" tabIndex={-1}>', '</main>'];
  const appDir = (opts.appDir ?? 'app').replace(/\/+$/, '');
  const migration = nextMigrationId(opts.existing ?? [], 'create_users');
  return [
    ...appContextFiles(appDir).filter((f) => !f.path.endsWith('/session.ts')),
    {
      path: `${appDir}/lib/auth.ts`,
      contents: `import { defineAuth, type ResolvedAuth } from 'pledgestack/auth';

let resolved: Promise<ResolvedAuth> | undefined;

/**
 * Auth as configuration (ROADMAP goal 66). Secrets come from the
 * environment: PLEDGE_SESSION_SECRET (32+ chars). Add OAuth providers with
 * { id: 'github', clientId, clientSecret, redirectUri }.
 *
 * Resolved on first use rather than with a top-level await, so modules that
 * import it load in any bundle format and \`pledge build\` can prerender
 * pages without the session secret.
 */
export function getAuth(): Promise<ResolvedAuth> {
  resolved ??= defineAuth({
    appName: process.env.APP_NAME ?? 'PledgeJS app',
    origin: process.env.APP_ORIGIN ?? 'http://localhost:3000',
    session: { store: 'memory' },
    providers: ['password'],
    mfa: true,
    passkeys: true,
    passwordReset: { ttlSeconds: 3600 },
  });
  return resolved;
}
`,
    },
    {
      path: `${appDir}/lib/users.ts`,
      contents: `import { defineSchema, f } from 'pledgestack/kit';

/** Accounts are global (not tenant-scoped): each one belongs to one tenant. Create them with tools/create-user.mjs. */
export const User = defineSchema('users', {
  id: f.id(),
  email: f.email().pii(),
  password_hash: f.string({ max: 512 }),
  role: f.enum([${roleList}] as const).default('${roles.at(-1)}'),
  tenant_id: f.string({ max: 64 }),
});
`,
    },
    {
      path: `${appDir}/lib/session.ts`,
      contents: `import { f } from 'pledgestack/kit';
import { cookie } from 'pledgestack/server';
import { getAuth } from './auth';

export interface SessionUser {
  id: string;
  role: string;
  tenantId: string;
}

/** Reads and verifies the session cookie (revocable when a session store is configured). */
export async function getSessionUser(): Promise<SessionUser | null> {
  const token = cookie('__Host-pledge_session', f.string({ max: 4096 })) ?? cookie('__pledge_session', f.string({ max: 4096 }));
  if (!token) return null;
  const session = await (await getAuth()).sessions.verifySessionAsync(token);
  if (!session?.userId || typeof session.tenantId !== 'string') return null;
  return { id: session.userId, role: String(session.role ?? '${roles.at(-1)}'), tenantId: session.tenantId };
}
`,
    },
    {
      path: `${appDir}/lib/accounts.ts`,
      contents: `import { sql } from 'pledgestack/kit';
import { getDb } from './app-context';

/**
 * What to call these accounts on screen: id → email, for accounts of this
 * tenant. The session and the audit log hold only ids, so that no personal
 * data is copied into them; the name is looked up when a page shows it.
 */
export async function accountNames(tenantId: string, ids: Iterable<string>): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await (await getDb()).query<{ id: string; email: string }>(
    sql\`SELECT id, email FROM users WHERE tenant_id = \${tenantId} AND id IN (\${sql.join(unique.map((id) => sql\`\${id}\`))})\`,
  );
  return new Map(rows.map((r) => [r.id, r.email]));
}
`,
    },
    {
      path: `${appDir}/lib/login.ts`,
      contents: `import { action, createRepository, defineSchema, f, GLOBAL_SCOPE, HttpError, UnauthorizedError } from 'pledgestack/kit';
import { getDb } from './app-context';
import { getAuth } from './auth';
import { User } from './users';

const Login = defineSchema('login', { email: f.email().pii(), password: f.string({ max: 1024 }).pii() });
/** Compared against when the email is unknown, so timing does not reveal which accounts exist. */
let DUMMY_HASH: Promise<string> | undefined;

/**
 * Password sign-in as a hardened form (\`protect: 'strict'\`): a signed
 * single-use form token, a honeypot, a minimum fill time, a proof-of-work
 * puzzle that gets harder after failures, per-IP limits and lockouts. Every
 * refusal is audited with its reason. The per-account lockout below still
 * counts wrong passwords across IPs.
 */
export const signIn = action(
  { name: 'auth.login', input: Login, protect: 'strict' },
  async (input) => {
    const { password } = input;
    // Accounts are stored in lower case: Ada@Example.com signs in as ada@example.com.
    const email = input.email.toLowerCase();
    const auth = await getAuth();
    DUMMY_HASH ??= auth.password!.hash('pledge-timing-equalizer');
    if (await auth.lockout?.isLocked(email)) throw new HttpError(429, 'locked');
    const users = createRepository(await getDb(), User);
    const [user] = (await users.list(GLOBAL_SCOPE, { filters: { email }, pageSize: 1 })).rows;
    // Always run a full hash comparison so response time does not reveal whether the email exists.
    const ok = await auth.password!.verify(password, user?.password_hash ?? await DUMMY_HASH);
    if (!user || !ok) {
      await auth.lockout?.recordFailure(email);
      throw new UnauthorizedError();
    }
    await auth.lockout?.recordSuccess(email);
    return { userId: user.id, role: user.role, tenantId: user.tenant_id };
  },
);
`,
    },
    {
      path: `${appDir}/api/auth/login/route.ts`,
      contents: `import { clientIp } from 'pledgestack/server';
import { getAuth } from '../../../lib/auth';
import { signIn } from '../../../lib/login';

export async function POST(request: Request) {
  const result = await signIn.handleRequest(request, { ip: clientIp() });
  if (!result.ok) {
    const error = result.status === 429 ? 'locked' : '1';
    return Response.redirect(new URL('/login?error=' + error, request.url), 303);
  }
  const cookie = await (await getAuth()).sessions.issueSessionCookie(result.data);
  return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': cookie } });
}
`,
    },
    {
      path: `${appDir}/api/auth/logout/route.ts`,
      contents: `import { getAuth } from '../../../lib/auth';

export async function POST(request: Request) {
  const auth = await getAuth();
  const jar = request.headers.get('cookie') ?? '';
  const token = /(?:^|;\\s*)(?:__Host-pledge_session|__pledge_session)=([^;]+)/.exec(jar)?.[1] ?? null;
  const cookie = await auth.sessions.destroySession(token);
  return new Response(null, { status: 303, headers: { location: '/login', 'set-cookie': cookie } });
}
`,
    },
    {
      path: `${appDir}/login/GuardFields.sprout.ts`,
      contents: `import { vanillaSprout } from 'pledgestack/sprout';
import { guardFields } from 'pledgestack/kit/guard-fields';

/** The page's only client JS (about 2 KB, no React): solves the sign-in puzzle on submit. */
export default vanillaSprout('GuardFields', guardFields);
`,
    },
    {
      path: `${appDir}/login/page.tsx`,
      contents: `import type { PageInputProps } from 'pledgestack';
import { defineSearchParams, sp } from 'pledgestack/kit';
import { clientIp } from 'pledgestack/server';
import { csrfToken } from '../lib/app-context';
import { signIn } from '../lib/login';
import GuardFields from './GuardFields.sprout';

// Server-rendered; only the GuardFields sprout runs in the browser.
export const hydration = 'islands';

export const metadata = { title: 'Sign in' };

/** Checked before the page runs: a value the schema refuses is a 400. */
export const input = { searchParams: defineSearchParams({ error: sp.string({ max: 32 }) }) };

/** Plain HTML form; the sprout solves the anti-bot puzzle before it posts. */
export default async function LoginPage({ searchParams }: PageInputProps<typeof input>) {
  const csrf = await csrfToken();
  const guard = await signIn.issueGuard({ csrfToken: csrf, ip: clientIp() });
  return (
    ${open}
      <h1>Sign in</h1>
      {searchParams.error && <p role="alert">{searchParams.error === 'locked' ? 'Too many attempts — try again later.' : 'Wrong email or password.'}</p>}
      <form method="post" action="/api/auth/login">
        <input type="hidden" name="_csrf" value={csrf} />
        <GuardFields guard={guard} grow="load" />
        <div data-field="email">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="username" required />
        </div>
        <div data-field="password">
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required />
        </div>
        <button type="submit">Sign in</button>
      </form>
    ${close}
  );
}
`,
    },
    {
      path: `migrations/${migration}.sql`,
      contents: `CREATE TABLE IF NOT EXISTS "users" (
  "id" TEXT PRIMARY KEY,
  "email" TEXT NOT NULL UNIQUE,
  "password_hash" TEXT NOT NULL,
  "role" TEXT,
  "tenant_id" TEXT NOT NULL
);
`,
    },
    {
      path: 'tools/create-user.mjs',
      contents: `// Creates an account, or gives an existing one a new password:
//   node tools/create-user.mjs <email> <${roles.join('|')}> <tenant>
// Applies the SQL files in migrations/ first. The password is random and
// shown once. On the server, set the same variables as the app (or
// NODE_ENV=production, to read .env.production). SQLite is built into
// Node 22.13 and later.
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { hashPassword } from 'pledgestack/auth';
import { loadMigrations, openSqlite, runMigrations, sql } from 'pledgestack/kit';

const ROLES = [${roleList}];
const [email = '', role = '', tenant = ''] = process.argv.slice(2);
if (!/^[^@\\s]+@[^@\\s]+$/.test(email) || !ROLES.includes(role) || !/^[A-Za-z0-9_-]{1,64}$/.test(tenant)) {
  console.error('usage: node tools/create-user.mjs <email> <${roles.join('|')}> <tenant>');
  process.exit(1);
}

// The files the app reads. loadEnvFile keeps what is set already, so the most specific one goes first.
const mode = process.env.NODE_ENV ?? 'development';
for (const file of [\`.env.\${mode}.local\`, \`.env.\${mode}\`, '.env.local', '.env']) {
  if (existsSync(file)) process.loadEnvFile(file);
}

// The same database as getDb() in ${appDir}/lib/app-context.ts: when you change one, change both.
const file = process.env.SQLITE_PATH || 'data/app.db';
const db = await openSqlite(file).catch((e) => {
  console.error(e.message);
  process.exit(1);
});
await runMigrations(db, loadMigrations('migrations'));

const password = randomBytes(12).toString('base64url');
const hash = await hashPassword(password);
const [account] = await db.query(sql\`SELECT id FROM users WHERE email = \${email.toLowerCase()}\`);
await db.transaction(async (tx) => {
  await tx.execute(sql\`INSERT INTO users (id, email, password_hash, role, tenant_id)
    VALUES (\${randomUUID()}, \${email.toLowerCase()}, \${hash}, \${role}, \${tenant})
    ON CONFLICT (email) DO UPDATE SET password_hash = excluded.password_hash, role = excluded.role, tenant_id = excluded.tenant_id\`);
${opts.membersTable ? `  // Someone who signed in before is a member as well, with a role and tenant there.
  if (account) await tx.execute(sql\`UPDATE members SET role = \${role}, tenant_id = \${tenant} WHERE id = \${account.id}\`);
` : ''}});
await db.close?.();
console.log(\`\${email.toLowerCase()} is \${role} of \${tenant} in \${file}, password: \${password}\`);
if (account) {
  console.log('This account existed. Whoever is signed in with it stays signed in, and can keep the old role and tenant.');
  console.log('Sessions are in the memory of the app: restart the app now to end them. (If you set another store in ${appDir}/lib/auth.ts, delete the sessions of user ' + account.id + ' there.)');
}
`,
    },
  ];
}

/** `pledge add payments` — provider-agnostic checkout action, Money totals and a verified webhook. */
export function generatePayments(opts: GenerateOptions & { provider?: 'stripe' | 'generic'; currency?: string } = {}): GeneratedFile[] {
  const appDir = (opts.appDir ?? 'app').replace(/\/+$/, '');
  const currency = opts.currency ?? 'EUR';
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('currency must be an ISO 4217 code');
  const provider = opts.provider ?? 'stripe';
  const migration = nextMigrationId(opts.existing ?? [], 'create_payments');
  return [
    ...appContextFiles(appDir),
    {
      path: `${appDir}/lib/payments.ts`,
      contents: `import { defineSchema, f, Money } from 'pledgestack/kit';

/** Recorded payments (tenant-scoped). Amounts are exact Money, never floats. */
export const Payment = defineSchema('payments', {
  id: f.id(),
  provider_ref: f.string({ max: 255 }),
  amount: f.money('${currency}'),
  status: f.enum(['pending', 'paid', 'failed', 'refunded'] as const).default('pending'),
}, { tenantColumn: 'tenant_id' });

export interface CheckoutLine {
  sku: string;
  unitPrice: Money;
  quantity: number;
}

/** Provider-agnostic: implement this with your PSP's SDK (no account is created here). */
export interface PaymentProvider {
  createCheckout(input: { total: Money; reference: string; successUrl: string; cancelUrl: string }): Promise<{ id: string; url: string }>;
}

/** Sum of line totals — integer quantities only (Money.mul rejects floats). */
export function orderTotal(lines: readonly CheckoutLine[]): Money {
  return lines.reduce((sum, l) => sum.add(l.unitPrice.mul(l.quantity)), Money.zero('${currency}'));
}

/** Development provider: returns a local URL instead of calling a PSP. */
export const devProvider: PaymentProvider = {
  async createCheckout({ reference }) {
    return { id: \`dev_\${reference}\`, url: \`/checkout/dev?ref=\${encodeURIComponent(reference)}\` };
  },
};
`,
    },
    {
      path: `${appDir}/api/checkout/route.ts`,
      contents: `import { action, defineSchema, f, formResponse, httpErrorResponse, Money } from 'pledgestack/kit';
import { requireContext } from '../../lib/app-context';
import { devProvider, orderTotal, type PaymentProvider } from '../../lib/payments';

/** Server-side price list: the client sends SKUs and quantities, never prices. */
const PRICES: Record<string, Money> = { 'demo-sku': Money.of('19.99', '${currency}') };
const provider: PaymentProvider = devProvider;

const Checkout = defineSchema('checkout', { sku: f.string({ max: 64 }), quantity: f.int({ min: 1, max: 99 }) });

const startCheckout = action({ name: 'checkout.start', input: Checkout }, async (input) => {
  const unitPrice = PRICES[input.sku];
  if (!unitPrice) throw new Error('unknown sku');
  const total = orderTotal([{ sku: input.sku, unitPrice, quantity: input.quantity }]);
  return provider.createCheckout({ total, reference: crypto.randomUUID(), successUrl: '/checkout/success', cancelUrl: '/cart' });
});

export async function POST(request: Request) {
  try {
    const ctx = await requireContext();
    const result = await startCheckout.handleRequest(request, ctx);
    if (result.ok && result.data.url.startsWith('/')) return new Response(null, { status: 303, headers: { location: result.data.url } });
    return formResponse(result, request, { redirectTo: '/cart' }) ?? Response.json(result, { status: result.ok ? 200 : result.status });
  } catch (e) {
    return httpErrorResponse(e);
  }
}
`,
    },
    {
      path: `${appDir}/api/webhooks/payments/route.ts`,
      contents: `import { webhook } from 'pledgestack/kit';

/**
 * Payment webhooks: signature verified (${provider === 'stripe' ? 'Stripe t=,v1= scheme' : 'generic HMAC scheme'}),
 * replays outside a 5-minute window rejected, each event id processed once.
 * Use a shared IdempotencyStore (DB/Redis) when running several instances.
 */
async function onEvent(event: { type: string }): Promise<void> {
  switch (event.type) {
    case 'checkout.session.completed':
      // Look the payment up by its provider reference. Mark it paid only when the event says
      // that it was paid, and with the amount and currency you asked for.
      break;
    default:
      break;
  }
}

// Built on first use, after the secret check: webhook() refuses an empty
// secret, so building it at import time would crash the module instead of
// answering 503.
let handler: ((request: Request) => Promise<Response>) | undefined;

export async function POST(request: Request) {
  const secret = process.env.PAYMENTS_WEBHOOK_SECRET;
  if (!secret) return new Response('Webhook secret not configured', { status: 503 });
  handler ??= webhook<{ type?: string; data?: unknown }>('${provider}', onEvent, { secret });
  return handler(request);
}
`,
    },
    {
      path: `migrations/${migration}.sql`,
      contents: `CREATE TABLE IF NOT EXISTS "payments" (
  "tenant_id" TEXT NOT NULL,
  "id" TEXT PRIMARY KEY,
  "provider_ref" TEXT NOT NULL,
  "amount" BIGINT NOT NULL,
  "status" TEXT
);
`,
    },
  ];
}

export interface WriteResult {
  written: string[];
  skipped: string[];
}

/** Writes files under `root`, never escaping it and never overwriting real code. */
export function writeGenerated(root: string, files: readonly GeneratedFile[], opts: { force?: boolean; dryRun?: boolean } = {}): WriteResult {
  const base = resolve(root);
  const result: WriteResult = { written: [], skipped: [] };
  for (const file of files) {
    const target = resolve(base, ...file.path.split('/'));
    if (!target.startsWith(base + sep)) throw new Error(`refusing to write outside the project: ${file.path}`);
    if (existsSync(target)) {
      const current = readFileSync(target, 'utf8');
      if (current === file.contents || (!opts.force && !current.includes(STUB_MARKER))) {
        result.skipped.push(file.path);
        continue;
      }
    }
    if (!opts.dryRun) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file.contents);
    }
    result.written.push(file.path);
  }
  return result;
}

/** The names a module exports, as far as a generator needs to know them. */
function exportedNames(source: string): Set<string> {
  const names = new Set<string>();
  if (/^export\s+default\b/m.test(source)) names.add('default');
  for (const [, name] of source.matchAll(/^export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|interface|type|enum)\s+([\w$]+)/gm)) names.add(name);
  for (const [, list] of source.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of list.split(',')) {
      const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop();
      if (name) names.add(name);
    }
  }
  return names;
}

const createdTables = (sqlText: string) => [...sqlText.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?/gi)].map((m) => m[1].toLowerCase());

/**
 * Why `files` cannot be added next to what the project has: an existing file
 * that lacks names the new code imports from it, or a table made by another
 * migration. Empty when they fit. Without this check the command would leave
 * out the file and report success, and the app would not build.
 */
export function findConflicts(root: string, files: readonly GeneratedFile[]): string[] {
  const conflicts: string[] = [];
  const migrations = listMigrations(root).filter((f) => f.endsWith('.sql')).map((path) => ({ path, tables: createdTables(readFileSync(join(root, path), 'utf8')) }));
  for (const file of files) {
    if (file.path.startsWith('migrations/')) {
      for (const table of createdTables(file.contents)) {
        const other = migrations.find((m) => m.path !== file.path && m.tables.includes(table));
        if (other) conflicts.push(`${other.path} already makes a table "${table}". Rename that table, with a migration that does so, or leave this out.`);
      }
      continue;
    }
    const target = join(root, file.path);
    if (!existsSync(target)) continue;
    const current = readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
    if (current === file.contents || current.includes(STUB_MARKER)) continue;
    const has = exportedNames(current);
    const missing = [...exportedNames(file.contents)].filter((name) => !has.has(name));
    if (missing.length) conflicts.push(`${file.path} exists and does not export ${missing.join(', ')}. Move your file to another name, or add ${missing.length === 1 ? 'that export' : 'those exports'} to it.`);
  }
  return conflicts;
}

/** Leaves out a migration the project already has, word for word: running a generator again must not number it anew. */
function withoutRepeatedMigrations(root: string, files: readonly GeneratedFile[]): GeneratedFile[] {
  const present = new Set(listMigrations(root).map((f) => readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n')));
  return files.filter((f) => !f.path.startsWith('migrations/') || !present.has(f.contents));
}

function listMigrations(root: string): string[] {
  const dir = join(root, 'migrations');
  return existsSync(dir) ? readdirSync(dir).map((f) => `migrations/${f}`) : [];
}

/** A table `members` with a role and tenant per person, as in the admin starter. */
function hasMembersTable(root: string): boolean {
  return listMigrations(root).filter((f) => f.endsWith('.sql')).some((f) => {
    const columns = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?members"?\s*\(([^;]*)\)/i.exec(readFileSync(join(root, f), 'utf8'))?.[1] ?? '';
    return ['id', 'tenant_id', 'role'].every((name) => new RegExp(`(^|[\\s",(])${name}["\\s]`).test(columns));
  });
}

export const ADD_USAGE = 'pledge add list | pledge add resource <name> [field:type…] | pledge add auth [role…] | pledge add payments [stripe|generic]';

/** CLI entry: `pledge add <what> …`. Returns the process exit code. */
export function addCommand(args: readonly string[], opts: { cwd?: string; force?: boolean; dryRun?: boolean } = {}): number {
  const root = opts.cwd ?? process.cwd();
  const [what, ...rest] = args;
  const existing = listMigrations(root);
  const layout = ['app/layout.tsx', 'app/layout.jsx'].map((f) => join(root, f)).find((f) => existsSync(f));
  const mainInLayout = layout !== undefined && /<main[\s>]/.test(readFileSync(layout, 'utf8'));
  let files: GeneratedFile[];
  if (what === 'list' || what === undefined) {
    console.log(formatAddonCatalog());
    return what === 'list' ? 0 : 1;
  }
  try {
    if (what === 'resource') {
      const [name, ...fields] = rest;
      if (!name) throw new Error(`missing resource name — ${ADD_USAGE}`);
      files = generateResource(name, fields, { existing, mainInLayout });
    } else if (what === 'auth') {
      files = generateAuth({ existing, roles: rest, mainInLayout, membersTable: hasMembersTable(root) });
    } else if (what === 'payments') {
      const provider = rest[0] === 'generic' ? 'generic' : 'stripe';
      files = generatePayments({ existing, provider });
    } else {
      console.error(`Usage: ${ADD_USAGE}`);
      return 1;
    }
  } catch (e) {
    console.error(`  ✖ ${(e as Error).message}`);
    return 1;
  }
  files = withoutRepeatedMigrations(root, files);
  const conflicts = opts.force ? [] : findConflicts(root, files);
  if (conflicts.length) {
    console.error(`  ✖ pledge add ${what} does not fit this project yet. Nothing was written.`);
    for (const c of conflicts) console.error(`    - ${c}`);
    return 1;
  }
  const { written, skipped } = writeGenerated(root, files, opts);
  for (const f of written) console.log(`  ${opts.dryRun ? 'would write' : 'created'} ${f}`);
  for (const f of skipped) console.log(`  skipped ${f} (exists)`);
  if (!opts.dryRun && files.some((f) => f.path.endsWith('/lib/app-context.ts')) && !grantsDataFolder(root)) {
    console.log(`\n  ⚠ In production this app may not write files yet, and its database is data/app.db.`);
    console.log(`    In pledge.config.ts, add '${DATA_GRANT}' to capabilities.defaultApp:`);
    console.log(`    for example  capabilities: { defaultApp: ['db', 'env', '${DATA_GRANT}'] },`);
  }
  if (what === 'auth' && !opts.dryRun) {
    const role = rest[0] ?? DEFAULT_ROLES[0];
    console.log('\n  Next (accounts are kept in SQLite, which needs Node 22.13 or later):');
    console.log('  1. Set PLEDGE_SESSION_SECRET to 32 or more random characters (in development: in .env).');
    console.log(`  2. node tools/create-user.mjs you@example.com ${role} main   applies migrations/ and makes the first account.`);
    console.log('  3. Sign in at /login. getSessionUser() in app/lib/session.ts tells your pages who is signed in.');
  }
  if (what === 'resource' && !opts.dryRun) {
    const name = rest[0];
    console.log(`\n  Your pages are at /${name}. Add them to your menu, for example in app/layout.tsx:`);
    console.log(`    <a href="/${name}">${humanize(name)}</a>`);
    if (readFileSync(join(root, 'app/lib/session.ts'), 'utf8').includes(STUB_MARKER)) console.log('  They answer 401 until people can sign in: pledge add auth');
  }
  if (what === 'resource' && !existsSync(join(root, 'node_modules', 'vitest'))) {
    console.log('  The generated tests use Vitest — pnpm add -D vitest, then npx vitest run tests');
  }
  return 0;
}
