import { cookie, csrfToken as issueFormCsrfToken } from 'pledgestack/server';
import {
  createAuditLog, createNotifications, createQueue, createRepository, defineFlags, f, loadMigrations, MemoryAuditSink,
  memoryJobBackend, memoryNotificationStore, openSqlite, runMigrations, sql, tenantScope, UnauthorizedError,
  type Database, type TenantScope,
} from 'pledgestack/kit';
import { demoMode } from './demo';
import { OPERATOR_TENANT, permissions, platformPermissions, type Permission, type Role } from './permissions';
import { Member, Settings, Tenant } from './schema';

/**
 * Process-wide state, kept on globalThis so it survives module reloads in
 * development. Only the database can be kept on disk (SQLITE_PATH, a file in data/). The audit
 * log, jobs, feature flags and notifications are in memory and empty again
 * after a restart: README.md names what to use instead.
 */
interface AppState {
  db?: Promise<Database>;
  auditSink: MemoryAuditSink;
  queue: ReturnType<typeof createQueue>;
  /** Ids of export jobs that already failed once (the demo "flaky export service"). */
  flaky: Set<string>;
  flags: ReturnType<typeof createFlags>;
}
const KEY = Symbol.for('pledge.admin-starter');
const g = globalThis as unknown as Record<symbol, AppState | undefined>;

function state(): AppState {
  if (g[KEY]) return g[KEY];
  const auditSink = new MemoryAuditSink();
  const queue = createQueue({ backend: memoryJobBackend() });
  const s: AppState = { auditSink, queue, flaky: new Set(), flags: createFlags() };
  g[KEY] = s;
  return s;
}

export const auditSink = () => state().auditSink;
export const auditLog = createAuditLog({ sinks: [{ write: (e) => state().auditSink.write(e) }] });
export const queue = () => state().queue;

/** The database, opened by the first request that needs it. */
export function getDb(): Promise<Database> {
  const s = state();
  s.db ??= init(s).catch((e) => {
    // The next request tries again.
    s.db = undefined;
    throw e;
  });
  return s.db;
}

export const users = async () => createRepository(await getDb(), Member);
export const tenants = async () => createRepository(await getDb(), Tenant);
export const settings = async () => createRepository(await getDb(), Settings);
/** Where the list of customers is kept: a scope of its own, which no member belongs to. */
export const PLATFORM = tenantScope('platform');

/** Server-evaluated feature flags (per tenant or role); off unless a rule turns them on. */
export const FLAGS = {
  'reports.export': { description: 'Download the audit log as CSV or Excel' },
  'audit.retention-90d': { description: 'Show 90 days in the audit log instead of 30' },
};
function createFlags() {
  return defineFlags(FLAGS);
}
export const flags = state().flags;

type Context = { user: CurrentUser; tenant: TenantScope };

export async function auditDays(ctx: Context): Promise<number> {
  return (await flags.isEnabled('audit.retention-90d', ctx)) ? 90 : 30;
}

/** This tenant's audit events of the days it may see, newest first. */
export async function auditEvents(ctx: Context) {
  const since = new Date(Date.now() - (await auditDays(ctx)) * 86_400_000).toISOString();
  return auditSink().events.filter((e) => e.tenant === ctx.tenant.tenantId && e.at >= since).reverse();
}

/** id → name of these members of the tenant. The log holds only ids: the name is looked up when a page shows it. */
export async function memberNames(ctx: Context, ids: Iterable<string>): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await (await getDb()).query<{ id: string; name: string }>(
    sql`SELECT id, name FROM members WHERE tenant_id = ${ctx.tenant.tenantId} AND id IN (${sql.join(unique.map((id) => sql`${id}`))})`,
  );
  return new Map(rows.map((r) => [r.id, r.name]));
}

export const notifications = createNotifications({
  store: memoryNotificationStore(),
  permissions,
  resolveUser: async (tenantId, userId) => {
    const u = await (await users()).get(tenantScope(tenantId), userId);
    return u ? { id: u.id, role: u.role, email: u.email, permissions: platformPermissions({ tenantId, role: u.role }) } : null;
  },
});

/** Exports a report; the first run of each job fails, to show dead letters and the retry button. */
function registerSampleJob(s: AppState): void {
  s.queue.job<{ report: string }>('reports.export', async (payload, job) => {
    if (!s.flaky.has(job.id)) {
      s.flaky.add(job.id);
      throw new Error(`export service unavailable (${payload.report})`);
    }
  }, { attempts: 1 });
}

async function init(s: AppState): Promise<Database> {
  const db = await openSqlite(process.env.SQLITE_PATH || ':memory:');
  await runMigrations(db, loadMigrations('migrations'));
  if (demoMode()) await addSampleData(db, s);
  return db;
}

/** The demo user of each role and tenant; the ids are fixed so that the demo session can point at them. */
const DEMO_USERS = [
  { id: 'u-ada', name: 'Ada Lovelace', email: 'ada@acme.example', role: 'admin', tenantId: 'acme' },
  { id: 'u-grace', name: 'Grace Hopper', email: 'grace@acme.example', role: 'manager', tenantId: 'acme' },
  { id: 'u-alan', name: 'Alan Turing', email: 'alan@acme.example', role: 'viewer', tenantId: 'acme' },
  { id: 'u-mary', name: 'Mary Jackson', email: 'mary@globex.example', role: 'admin', tenantId: 'globex' },
  { id: 'u-katherine', name: 'Katherine Johnson', email: 'katherine@operator.example', role: 'admin', tenantId: OPERATOR_TENANT },
] as const;

/** Development only: a real app starts empty. */
async function addSampleData(db: Database, s: AppState): Promise<void> {
  if ((await createRepository(db, Member).list(tenantScope('acme'), { pageSize: 1 })).total > 0) return;
  for (const u of DEMO_USERS) {
    await db.execute(sql`INSERT INTO members (tenant_id, id, name, email, role) VALUES (${u.tenantId}, ${u.id}, ${u.name}, ${u.email}, ${u.role})`);
  }
  for (const [id, name, plan] of [['acme', 'Acme Corp', 'pro'], ['globex', 'Globex', 'free']] as const) {
    await db.execute(sql`INSERT INTO tenants (tenant_id, id, name, plan) VALUES (${PLATFORM.tenantId}, ${id}, ${name}, ${plan})`);
  }
  await createRepository(db, Settings).create(tenantScope('acme'), { org_name: 'Acme Corp', support_email: 'support@acme.example', require_mfa: false });
  // One export fails and lands in the dead letters; the operator is notified.
  registerSampleJob(s);
  await s.queue.backend.push({ id: 'job-q3-export', name: 'reports.export', payload: { report: 'q3' }, attempts: 0, maxAttempts: 1, runAt: Date.now(), status: 'pending', createdAt: Date.now(), updatedAt: Date.now() });
  await s.queue.tick();
  // Sample data goes straight to the store: notify() looks members up through getDb(), which is this very promise.
  await notifications.store.add({
    id: 'ntf_seed_export', tenantId: OPERATOR_TENANT, userId: 'u-katherine', type: 'jobs.failed', title: 'Report export failed',
    body: 'The Q3 export is in the dead letters.', link: '/jobs', permission: 'jobs.read', createdAt: Date.now(), readAt: null, emailedAt: null,
  });
}

export interface SignedInUser {
  id: string;
  name: string;
  role: Role;
  tenantId: string;
}

export interface CurrentUser extends SignedInUser {
  /** On top of the role: what a platform operator may do across tenants. */
  permissions: readonly Permission[];
}

/**
 * Demo session for local development: a member of "acme", or the platform
 * operator (the switch at the top of the page sets the `demo_role` cookie).
 * Everywhere else every page answers 401 until you add real sign-in:
 * README.md has the code that replaces this function.
 */
export async function signedInUser(): Promise<SignedInUser | null> {
  if (!demoMode()) return null;
  const choice = cookie('demo_role', f.enum(['admin', 'manager', 'viewer', 'operator']));
  const demo = choice === 'operator' ? DEMO_USERS.find((u) => u.tenantId === OPERATOR_TENANT) : DEMO_USERS.find((u) => u.role === choice);
  return demo ?? DEMO_USERS[0];
}

/** Who is asking, with every permission they hold; null when signed out. */
export async function currentUser(): Promise<CurrentUser | null> {
  const user = await signedInUser();
  return user && { ...user, permissions: platformPermissions(user) };
}

/** Signed-in user + tenant scope, or a 401. */
export async function requireContext(): Promise<{ user: CurrentUser; tenant: TenantScope }> {
  // The sample jobs and notifications are made together with the sample data.
  if (demoMode()) await getDb();
  const user = await currentUser();
  if (!user) throw new UnauthorizedError();
  return { user, tenant: tenantScope(user.tenantId) };
}

/** CSRF token for forms (double-submit cookie). */
export async function csrfToken(): Promise<string> {
  return issueFormCsrfToken();
}
