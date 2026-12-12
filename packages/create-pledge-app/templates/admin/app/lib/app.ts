import { cookies } from 'pledgestack/server';
import {
  createAuditLog, createNotifications, createQueue, createRepository, defineFlags, issueCsrfToken, MemoryAuditSink,
  memoryJobBackend, memoryNotificationStore, openSqlite, runMigrations, sql, tenantScope, UnauthorizedError,
  type Database, type TenantScope,
} from '@pledgestack/kit';
import { permissions, type Role } from './permissions';
import { Settings, Tenant, User } from './schema';

/**
 * Process-wide state, kept on globalThis so it survives module reloads in
 * development. In production use Postgres (`openPostgres`), the SQL job
 * backend (`sqlJobBackend(db)`) and a durable audit sink.
 */
interface AppState {
  db: Promise<Database>;
  auditSink: MemoryAuditSink;
  queue: ReturnType<typeof createQueue>;
  /** Ids of export jobs that already failed once (the demo "flaky export service"). */
  flaky: Set<string>;
}
const KEY = Symbol.for('pledge.admin-starter');
const g = globalThis as unknown as Record<symbol, AppState | undefined>;

function state(): AppState {
  if (g[KEY]) return g[KEY];
  const auditSink = new MemoryAuditSink();
  const queue = createQueue({ backend: memoryJobBackend() });
  const s: AppState = { auditSink, queue, flaky: new Set(), db: Promise.resolve(null as unknown as Database) };
  g[KEY] = s;
  registerJobs(s);
  s.db = init(s);
  return s;
}

export const auditSink = () => state().auditSink;
export const auditLog = createAuditLog({ sinks: [{ write: (e) => state().auditSink.write(e) }] });
export const queue = () => state().queue;
export const getDb = () => state().db;

export const users = async () => createRepository(await getDb(), User);
export const tenants = async () => createRepository(await getDb(), Tenant);
export const settings = async () => createRepository(await getDb(), Settings);
export const PLATFORM = tenantScope('platform');

/** Server-evaluated feature flags (per tenant or role); off unless a rule turns them on. */
export const flags = defineFlags({
  'reports.export': { description: 'CSV export of reports' },
  'audit.retention-90d': { description: 'Keep audit events for 90 days instead of 30' },
});

export const notifications = createNotifications({
  store: memoryNotificationStore(),
  permissions,
  resolveUser: async (tenantId, userId) => {
    const u = await (await users()).get(tenantScope(tenantId), userId);
    return u ? { id: u.id, role: u.role, email: u.email } : null;
  },
});

function registerJobs(s: AppState): void {
  /** Exports a report; the first run of each job fails, to show dead letters and the retry button. */
  s.queue.job<{ report: string }>('reports.export', async (payload, job) => {
    if (!s.flaky.has(job.id)) {
      s.flaky.add(job.id);
      throw new Error(`export service unavailable (${payload.report})`);
    }
  }, { attempts: 1 });
}

async function init(s: AppState): Promise<Database> {
  const db = await openSqlite(process.env.SQLITE_PATH ?? ':memory:');
  await runMigrations(db, [{ id: '0001_admin', sql: [User, Tenant, Settings].map((t) => `${t.createTableSql(db.dialect)};`).join('\n') }]);
  await seed(db, s);
  return db;
}

async function seed(db: Database, s: AppState): Promise<void> {
  const acme = tenantScope('acme');
  const userRepo = createRepository(db, User);
  if ((await userRepo.list(acme, { pageSize: 1 })).total > 0) return;
  for (const [id, name, email, role] of [
    ['u-ada', 'Ada Lovelace', 'ada@acme.example', 'admin'],
    ['u-grace', 'Grace Hopper', 'grace@acme.example', 'manager'],
    ['u-alan', 'Alan Turing', 'alan@acme.example', 'viewer'],
  ] as const) {
    // Fixed ids so the demo session can point at real members.
    await db.execute(sql`INSERT INTO users (tenant_id, id, name, email, role) VALUES (${'acme'}, ${id}, ${name}, ${email}, ${role})`);
  }
  const tenantRepo = createRepository(db, Tenant);
  await tenantRepo.create(PLATFORM, { name: 'Acme Corp', plan: 'pro' });
  await tenantRepo.create(PLATFORM, { name: 'Globex', plan: 'free' });
  await createRepository(db, Settings).create(acme, { org_name: 'Acme Corp', support_email: 'support@acme.example', require_mfa: false });
  // One export fails and lands in the dead letters; its owner is notified.
  await s.queue.backend.push({ id: 'job-q3-export', name: 'reports.export', payload: { report: 'q3' }, attempts: 0, maxAttempts: 1, runAt: Date.now(), status: 'pending', createdAt: Date.now(), updatedAt: Date.now() });
  await s.queue.tick();
  // Seed data goes straight to the store: notify() looks members up through getDb(), which is this very promise.
  await notifications.store.add({
    id: 'ntf_seed_export', tenantId: 'acme', userId: 'u-ada', type: 'jobs.failed', title: 'Report export failed',
    body: 'The Q3 export is in the dead letters.', link: '/jobs', permission: 'jobs.read', createdAt: Date.now(), readAt: null, emailedAt: null,
  });
}

export interface CurrentUser {
  id: string;
  name: string;
  role: Role;
  tenantId: string;
}

/**
 * Demo session for local development: a member of the "acme" tenant (set a
 * `demo_role=manager|viewer` cookie to try other roles). Disabled in
 * production — run `pledge add auth` for real sign-in.
 */
export async function currentUser(): Promise<CurrentUser | null> {
  if (process.env.NODE_ENV === 'production') return null;
  const jar = await cookies();
  const role: Role = jar.demo_role === 'manager' || jar.demo_role === 'viewer' ? jar.demo_role : 'admin';
  const id = role === 'admin' ? 'u-ada' : role === 'manager' ? 'u-grace' : 'u-alan';
  const name = role === 'admin' ? 'Ada Lovelace' : role === 'manager' ? 'Grace Hopper' : 'Alan Turing';
  return { id, name, role, tenantId: 'acme' };
}

/** Signed-in user + tenant scope, or a 401. */
export async function requireContext(): Promise<{ user: CurrentUser; tenant: TenantScope }> {
  state();
  const user = await currentUser();
  if (!user) throw new UnauthorizedError();
  return { user, tenant: tenantScope(user.tenantId) };
}

/** CSRF token for forms (double-submit cookie). */
export async function csrfToken(): Promise<string> {
  const jar = await cookies();
  if (typeof jar.__pledge_csrf === 'string' && /^[a-f0-9]{64}$/.test(jar.__pledge_csrf)) return jar.__pledge_csrf;
  const { token } = issueCsrfToken();
  cookies((c) => c.set('__pledge_csrf', token, { path: '/', sameSite: 'lax', httpOnly: true }));
  return token;
}

/** Redirect after a no-JS form post. */
export function seeOther(request: Request, path: string): Response {
  return new Response(null, { status: 303, headers: { location: new URL(path, request.url).toString() } });
}
