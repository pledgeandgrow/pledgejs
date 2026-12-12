import { cookies } from 'pledgestack/server';
import {
  createAuditLog, createRepository, issueCsrfToken, MemoryAuditSink, Money, openSqlite, runMigrations,
  tenantScope, UnauthorizedError, type Database, type TenantScope,
} from '@pledgestack/kit';
import { Order } from './schema';

/** Audit log: every action() records actor, action, target and a PII-redacted diff here. */
export const auditSink = new MemoryAuditSink();
export const auditLog = createAuditLog({ sinks: [auditSink] });

let ready: Promise<Database> | undefined;

/**
 * SQLite via Node's built-in node:sqlite (Node >= 22.5) — set SQLITE_PATH to
 * persist. For Postgres: `openPostgres(secretFromEnv('DATABASE_URL').reveal())`
 * (from `@pledgestack/secret`) and add `pg`.
 */
export function getDb(): Promise<Database> {
  ready ??= (async () => {
    const db = await openSqlite(process.env.SQLITE_PATH ?? ':memory:');
    await runMigrations(db, [{ id: '0001_orders', sql: `${Order.createTableSql(db.dialect)};` }]);
    await seed(db);
    return db;
  })();
  return ready;
}

export function orders(db: Database) {
  return createRepository(db, Order);
}

async function seed(db: Database): Promise<void> {
  const demo = tenantScope('demo');
  const repo = orders(db);
  if ((await repo.list(demo, { pageSize: 1 })).total > 0) return;
  const rows = [
    ['Sarah Kim', 'sarah@example.com', '249.00', 'paid'],
    ['James Martinez', 'james@example.com', '89.50', 'pending'],
    ['Anna Liu', 'anna@example.com', '420.00', 'paid'],
    ['Tom Wilson', 'tom@example.com', '159.99', 'refunded'],
    ['Emma Davis', 'emma@example.com', '75.25', 'paid'],
  ] as const;
  for (const [customer, email, total, status] of rows) {
    await repo.create(demo, { customer, email, total: Money.of(total, 'USD'), status, placed_on: new Date() });
  }
}

export interface User {
  id: string;
  role: 'admin' | 'support' | 'viewer';
  tenantId: string;
}

/**
 * Demo session for local development: an admin of the "demo" tenant (set a
 * `demo_role=viewer|support` cookie to try other roles). Disabled in
 * production — run `pledge add auth` for real sign-in.
 */
export async function currentUser(): Promise<User | null> {
  if (process.env.NODE_ENV === 'production') return null;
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
  const jar = await cookies();
  if (typeof jar.__pledge_csrf === 'string' && /^[a-f0-9]{64}$/.test(jar.__pledge_csrf)) return jar.__pledge_csrf;
  const { token } = issueCsrfToken();
  cookies((c) => c.set('__pledge_csrf', token, { path: '/', sameSite: 'lax', httpOnly: true }));
  return token;
}
