import { cookies, csrfToken as issueFormCsrfToken } from 'pledgestack/server';
import {
  createAuditLog, createRepository, loadMigrations, MemoryAuditSink, Money, openSqlite, runMigrations,
  sql, tenantScope, UnauthorizedError, type Database, type TenantScope,
} from 'pledgestack/kit';
import { demoMode } from './demo';
import { Order } from './schema';

// One database and one audit log per process, kept on globalThis: they are
// shared by every route and survive module reloads in development.
interface State {
  auditSink: MemoryAuditSink;
  auditLog: ReturnType<typeof createAuditLog>;
  db?: Promise<Database>;
}
const g = globalThis as unknown as { __pledgeDashboard?: State };

function createState(): State {
  const sink = new MemoryAuditSink();
  return { auditSink: sink, auditLog: createAuditLog({ sinks: [sink] }) };
}
const state = (g.__pledgeDashboard ??= createState());

/**
 * Audit log: every action() records actor, action, target and a PII-redacted
 * diff here. In memory, so it is empty again after a restart: add a durable
 * sink (such as `jsonlAuditSink` from pledgestack/kit) before you go live.
 */
export const { auditSink, auditLog } = state;

/** This organisation's events, newest first. */
export function auditEvents(tenant: TenantScope) {
  return auditSink.events.filter((e) => e.tenant === tenant.tenantId).reverse();
}

/**
 * SQLite, built into Node 22.13 and later. Set SQLITE_PATH to keep the data:
 * a file in data/, where pledge.config.ts lets the app write. For Postgres: `openPostgres(secretFromEnv('DATABASE_URL').reveal())`
 * (from `pledgestack/secret`) and add `pg`.
 */
export function getDb(): Promise<Database> {
  state.db ??= (async () => {
    const db = await openSqlite(process.env.SQLITE_PATH || ':memory:');
    await runMigrations(db, loadMigrations('migrations'));
    if (demoMode()) await addSampleOrders(db);
    return db;
  })().catch((e) => {
    // The next request tries again.
    state.db = undefined;
    throw e;
  });
  return state.db;
}

export function orders(db: Database) {
  return createRepository(db, Order);
}

/** Count and sum per status, added up by the database: right for five orders and for five million. */
export async function orderTotals(tenant: TenantScope) {
  const rows = await (await getDb()).query<{ status: 'pending' | 'paid' | 'refunded'; n: number; minor: number }>(
    sql`SELECT status, COUNT(*) AS n, SUM(total) AS minor FROM orders WHERE tenant_id = ${tenant.tenantId} GROUP BY status`,
  );
  const of = (status: string) => {
    const row = rows.find((r) => r.status === status);
    return { count: Number(row?.n ?? 0), sum: Money.fromMinor(BigInt(row?.minor ?? 0), 'USD') };
  };
  return { pending: of('pending'), paid: of('paid'), refunded: of('refunded') };
}

/** Development only: with real sign-in an organisation starts empty. */
async function addSampleOrders(db: Database): Promise<void> {
  const demo = tenantScope('demo');
  const repo = orders(db);
  if ((await repo.list(demo, { pageSize: 1 })).total > 0) return;
  const rows = [
    ['Sarah Kim', 'sarah@example.com', '249.00', 'paid', 1],
    ['James Martinez', 'james@example.com', '89.50', 'pending', 2],
    ['Anna Liu', 'anna@example.com', '420.00', 'paid', 4],
    ['Tom Wilson', 'tom@example.com', '159.99', 'refunded', 9],
    ['Emma Davis', 'emma@example.com', '75.25', 'paid', 12],
  ] as const;
  for (const [customer, email, total, status, daysAgo] of rows) {
    await repo.create(demo, { customer, email, total: Money.of(total, 'USD'), status, placed_on: new Date(Date.now() - daysAgo * 86_400_000) });
  }
}

export interface User {
  id: string;
  role: 'admin' | 'support' | 'viewer';
  tenantId: string;
}

/**
 * Demo session for local development: an admin of the "demo" tenant (the
 * switch at the top of the page sets the `demo_role` cookie). Everywhere
 * else every page answers 401 until you add real sign-in: README.md has the
 * code that replaces this function.
 */
export async function currentUser(): Promise<User | null> {
  if (!demoMode()) return null;
  const jar = await cookies();
  const role = jar.demo_role === 'viewer' || jar.demo_role === 'support' ? jar.demo_role : 'admin';
  return { id: `demo-${role}`, role, tenantId: 'demo' };
}

/** Signed-in user + tenant scope, or a 401. */
export async function requireContext(): Promise<{ user: User; tenant: TenantScope }> {
  const user = await currentUser();
  if (!user) throw new UnauthorizedError();
  return { user, tenant: tenantScope(user.tenantId) };
}

/** CSRF token for forms (double-submit cookie). */
export async function csrfToken(): Promise<string> {
  return issueFormCsrfToken();
}
