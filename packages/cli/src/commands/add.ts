/**
 * `pledge add resource <name> [field:type…] | auth | payments`
 * (ROADMAP goals 81, 82).
 *
 * The generators are pure functions returning `{ path, contents }` files;
 * `writeGenerated` writes them without overwriting anything except files
 * still carrying the `pledge:stub` marker (placeholders a later generator is
 * meant to replace). Generated code uses `@pledgestack/kit`.
 */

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
  /** App directory (default `app`). */
  appDir?: string;
  /** Existing project files (relative, `/`-separated) — used to number migrations. */
  existing?: readonly string[];
}

/** Shared helpers every generator relies on; written only when missing. */
function appContextFiles(appDir: string): GeneratedFile[] {
  return [
    {
      path: `${appDir}/lib/app-context.ts`,
      contents: `import { cookies } from 'pledgestack/server';
import { issueCsrfToken, openSqlite, tenantScope, UnauthorizedError, type Database, type TenantScope } from '@pledgestack/kit';
import { getSessionUser, type SessionUser } from './session';

let db: Promise<Database> | undefined;

/** The app database. SQLite file by default; use openPostgres(process.env.DATABASE_URL!) in production. */
export function getDb(): Promise<Database> {
  db ??= openSqlite(process.env.SQLITE_PATH ?? 'data/app.db');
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
  const jar = await cookies();
  const existing = jar.__pledge_csrf;
  if (typeof existing === 'string' && /^[a-f0-9]{64}$/.test(existing)) return existing;
  const { token } = issueCsrfToken();
  cookies((c) => c.set('__pledge_csrf', token, { path: '/', sameSite: 'lax', httpOnly: true }));
  return token;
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

/** `pledge add resource <name> [fields…]` — schema, table page, form, API route, permissions, migration. */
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

  return [
    ...appContextFiles(appDir),
    {
      path: `${appDir}/${name}/schema.ts`,
      contents: `import { defineSchema, f, type InferInput, type InferRow } from '@pledgestack/kit';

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
      contents: `import { definePermissions } from '@pledgestack/kit';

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
      contents: `import { tableParams, type TableColumn } from '@pledgestack/kit';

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
      contents: `import { action, createRepository } from '@pledgestack/kit';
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

export const delete${Model} = action(
  { name: '${p('delete')}', permission: '${p('delete')}', permissions: ${perms}, revalidate: ['${name}'] },
  async (input, ctx) => {
    const id = (input as { id?: unknown }).id;
    if (typeof id !== 'string') throw new Error('id required');
    return { id, deleted: await (await repo()).remove(ctx.tenant!, id) };
  },
);
`,
    },
    {
      path: `${appDir}/api/${name}/route.ts`,
      contents: `import { createRepository, csvResponse, formResponse, httpErrorResponse, loadTable, toCsv } from '@pledgestack/kit';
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
      contents: `import { createRepository, loadTable } from '@pledgestack/kit';
import { DataTable } from '@pledgestack/kit/react';
import { getDb, requireContext } from '../lib/app-context';
import { ${Model} } from './schema';
import { ${perms} } from './permissions';
import { columns, searchFields, ${table} } from './table';

export default async function ${pascal(name)}Page({ searchParams }: { searchParams: Record<string, string> }) {
  const ctx = await requireContext();
  ${perms}.assert(ctx.user, '${p('read')}');
  const state = ${table}.parse(searchParams);
  const { rows, total } = await loadTable(createRepository(await getDb(), ${Model}), ctx.tenant, state, { searchFields });
  return (
    <main>
      <h1>${humanize(name)}</h1>
      {${perms}.can(ctx.user, '${p('create')}') && <a href="/${name}/new">New ${humanize(singular(name)).toLowerCase()}</a>}
      <DataTable columns={columns} rows={rows} total={total} state={state} params={${table}} basePath="/${name}" exportPath="/api/${name}" rowKey="id" />
    </main>
  );
}
`,
    },
    {
      path: `${appDir}/${name}/new/page.tsx`,
      contents: `import { Form } from '@pledgestack/kit/react';
import { csrfToken, requireContext } from '../../lib/app-context';
import { ${Model} } from '../schema';
import { ${perms} } from '../permissions';

export default async function New${Model}Page() {
  const ctx = await requireContext();
  ${perms}.assert(ctx.user, '${p('create')}');
  return (
    <main>
      <h1>New ${humanize(singular(name)).toLowerCase()}</h1>
      <Form action="/api/${name}" schema={${Model}} csrfToken={await csrfToken()} redirectTo="/${name}" submitLabel="Create" />
    </main>
  );
}
`,
    },
    {
      path: `migrations/${migration}.sql`,
      contents: createTableSql(name, fields),
    },
  ];
}

/** `pledge add auth` — defineAuth presets, users table, login/logout routes, session lookup. */
export function generateAuth(opts: GenerateOptions = {}): GeneratedFile[] {
  const appDir = (opts.appDir ?? 'app').replace(/\/+$/, '');
  const migration = nextMigrationId(opts.existing ?? [], 'create_users');
  return [
    ...appContextFiles(appDir).filter((f) => !f.path.endsWith('/session.ts')),
    {
      path: `${appDir}/lib/auth.ts`,
      contents: `import { defineAuth } from 'pledgestack/auth';

/**
 * Auth as configuration (ROADMAP goal 66). Secrets come from the
 * environment: PLEDGE_SESSION_SECRET (32+ chars). Add OAuth providers with
 * { id: 'github', clientId, clientSecret, redirectUri }.
 */
export const auth = await defineAuth({
  appName: process.env.APP_NAME ?? 'PledgeStack app',
  origin: process.env.APP_ORIGIN ?? 'http://localhost:3000',
  session: { store: 'memory' },
  providers: ['password'],
  mfa: true,
  passkeys: true,
  passwordReset: { ttlSeconds: 3600 },
});
`,
    },
    {
      path: `${appDir}/lib/users.ts`,
      contents: `import { defineSchema, f } from '@pledgestack/kit';

/** Users are global (not tenant-scoped): each one belongs to one tenant. */
export const User = defineSchema('users', {
  id: f.id(),
  email: f.email().pii(),
  password_hash: f.string({ max: 512 }),
  role: f.enum(['admin', 'editor', 'viewer'] as const).default('viewer'),
  tenant_id: f.string({ max: 64 }),
});
`,
    },
    {
      path: `${appDir}/lib/session.ts`,
      contents: `import { cookies } from 'pledgestack/server';
import { auth } from './auth';

export interface SessionUser {
  id: string;
  role: string;
  tenantId: string;
}

/** Reads and verifies the session cookie (revocable when a session store is configured). */
export async function getSessionUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  const token = jar['__Host-pledge_session'] ?? jar.__pledge_session;
  if (typeof token !== 'string') return null;
  const session = await auth.sessions.verifySessionAsync(token);
  if (!session?.userId || typeof session.tenantId !== 'string') return null;
  return { id: session.userId, role: String(session.role ?? 'viewer'), tenantId: session.tenantId };
}
`,
    },
    {
      path: `${appDir}/api/auth/login/route.ts`,
      contents: `import { CSRF_COOKIE, defineSchema, f, GLOBAL_SCOPE, createRepository, parseCookies } from '@pledgestack/kit';
import { validateCsrfToken } from 'pledgestack/auth';
import { getDb } from '../../../lib/app-context';
import { auth } from '../../../lib/auth';
import { User } from '../../../lib/users';

const Login = defineSchema('login', { email: f.email().pii(), password: f.string({ max: 1024 }).pii() });
/** Compared against when the email is unknown, so timing does not reveal which accounts exist. */
const DUMMY_HASH = await auth.password!.hash('pledge-timing-equalizer');

export async function POST(request: Request) {
  const form = await request.formData();
  const cookies = parseCookies(request.headers.get('cookie'));
  if (!validateCsrfToken(cookies[CSRF_COOKIE], String(form.get('_csrf') ?? ''))) return new Response('Forbidden', { status: 403 });
  const parsed = Login.parseForm(form);
  if (!parsed.ok) return Response.redirect(new URL('/login?error=1', request.url), 303);
  const { email, password } = parsed.value;
  if (await auth.lockout?.isLocked(email)) return Response.redirect(new URL('/login?error=locked', request.url), 303);
  const users = createRepository(await getDb(), User);
  const [user] = (await users.list(GLOBAL_SCOPE, { filters: { email }, pageSize: 1 })).rows;
  // Always run a full hash comparison so response time does not reveal whether the email exists.
  const ok = await auth.password!.verify(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    await auth.lockout?.recordFailure(email);
    return Response.redirect(new URL('/login?error=1', request.url), 303);
  }
  await auth.lockout?.recordSuccess(email);
  const cookie = await auth.sessions.issueSessionCookie({ userId: user.id, role: user.role, tenantId: user.tenant_id });
  return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': cookie } });
}
`,
    },
    {
      path: `${appDir}/api/auth/logout/route.ts`,
      contents: `import { auth } from '../../../lib/auth';

export async function POST(request: Request) {
  const jar = request.headers.get('cookie') ?? '';
  const token = /(?:^|;\\s*)(?:__Host-pledge_session|__pledge_session)=([^;]+)/.exec(jar)?.[1] ?? null;
  const cookie = await auth.sessions.destroySession(token);
  return new Response(null, { status: 303, headers: { location: '/login', 'set-cookie': cookie } });
}
`,
    },
    {
      path: `${appDir}/login/page.tsx`,
      contents: `import { csrfToken } from '../lib/app-context';

/** Plain HTML form: works without JavaScript; the route checks CSRF, lockout and the password. */
export default async function LoginPage({ searchParams }: { searchParams: Record<string, string> }) {
  return (
    <main>
      <h1>Sign in</h1>
      {searchParams.error && <p role="alert">{searchParams.error === 'locked' ? 'Too many attempts — try again later.' : 'Wrong email or password.'}</p>}
      <form method="post" action="/api/auth/login">
        <input type="hidden" name="_csrf" value={await csrfToken()} />
        <label>Email <input name="email" type="email" autoComplete="username" required /></label>
        <label>Password <input name="password" type="password" autoComplete="current-password" required /></label>
        <button type="submit">Sign in</button>
      </form>
    </main>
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
      contents: `import { defineSchema, f, Money } from '@pledgestack/kit';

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
      contents: `import { action, defineSchema, f, formResponse, httpErrorResponse, Money } from '@pledgestack/kit';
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
      contents: `import { webhook } from '@pledgestack/kit';

/**
 * Payment webhooks: signature verified (${provider === 'stripe' ? 'Stripe t=,v1= scheme' : 'generic HMAC scheme'}),
 * replays outside a 5-minute window rejected, each event id processed once.
 * Use a shared IdempotencyStore (DB/Redis) when running several instances.
 */
const handler = webhook<{ type?: string; data?: unknown }>('${provider}', async (event) => {
  switch (event.type) {
    case 'checkout.session.completed':
      // Mark the payment paid here (look it up by provider reference).
      break;
    default:
      break;
  }
}, { secret: process.env.PAYMENTS_WEBHOOK_SECRET ?? '' });

export async function POST(request: Request) {
  if (!process.env.PAYMENTS_WEBHOOK_SECRET) return new Response('Webhook secret not configured', { status: 503 });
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

function listMigrations(root: string): string[] {
  const dir = join(root, 'migrations');
  return existsSync(dir) ? readdirSync(dir).map((f) => `migrations/${f}`) : [];
}

export const ADD_USAGE = 'pledge add resource <name> [field:type…] | pledge add auth | pledge add payments [stripe|generic]';

/** CLI entry: `pledge add <what> …`. Returns the process exit code. */
export function addCommand(args: readonly string[], opts: { cwd?: string; force?: boolean; dryRun?: boolean } = {}): number {
  const root = opts.cwd ?? process.cwd();
  const [what, ...rest] = args;
  const existing = listMigrations(root);
  let files: GeneratedFile[];
  try {
    if (what === 'resource') {
      const [name, ...fields] = rest;
      if (!name) throw new Error(`missing resource name — ${ADD_USAGE}`);
      files = generateResource(name, fields, { existing });
    } else if (what === 'auth') {
      files = generateAuth({ existing });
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
  const { written, skipped } = writeGenerated(root, files, opts);
  for (const f of written) console.log(`  ${opts.dryRun ? 'would write' : 'created'} ${f}`);
  for (const f of skipped) console.log(`  skipped ${f} (exists)`);
  if (!existsSync(join(root, 'node_modules', '@pledgestack', 'kit'))) {
    console.log('\n  Next: add the toolkit — pnpm add @pledgestack/kit');
  }
  return 0;
}
