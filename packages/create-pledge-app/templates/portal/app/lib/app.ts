import { cookies, csrfToken as issueFormCsrfToken } from 'pledgestack/server';
import { secretFromEnv } from 'pledgestack/secret';
import {
  createAuditLog, createMailer, createRepository, createUploader, devInbox, loadMigrations, localDiskStorage,
  MemoryAuditSink, memoryStorage, openSqlite, runMigrations, tenantScope, UnauthorizedError,
  type Database, type StorageDriver, type TenantScope,
} from 'pledgestack/kit';
import { demoMode } from './demo';
import { inviteEmail } from './emails';
import { Invite, Project, ProjectFile } from './schema';

// Process-wide state, kept on globalThis: every route shares it, and it
// survives module reloads in development.
interface State {
  auditLog: ReturnType<typeof createAuditLog>;
  storage: StorageDriver;
  inbox: ReturnType<typeof devInbox>;
  db?: Promise<Database>;
}
const g = globalThis as unknown as { __pledgePortal?: State };
const uploadDir = process.env.UPLOAD_DIR || (demoMode() ? '' : 'data/uploads');
const state = (g.__pledgePortal ??= {
  auditLog: createAuditLog({ sinks: [new MemoryAuditSink()] }),
  storage: uploadDir ? localDiskStorage(uploadDir) : memoryStorage(),
  inbox: devInbox(),
});

export const auditLog = state.auditLog;

/** Uploaded files: in UPLOAD_DIR (data/uploads on the server), in memory in development. Swap for S3/R2 by implementing StorageDriver. */
export const storage = state.storage;

/** Downloads are signed, short-lived URLs — no guessable public file paths. */
export function downloadSecret(): string {
  let secret = '';
  try {
    secret = secretFromEnv('DOWNLOAD_URL_SECRET').reveal();
  } catch {
    /* not set */
  }
  if (secret.length >= 32) return secret;
  if (!demoMode()) throw new Error('DOWNLOAD_URL_SECRET (>= 32 chars) is required outside development');
  return 'development-only-download-secret-change-me';
}

export function uploaderFor(tenant: string) {
  // Images and PDFs, content-sniffed, 10 MiB max, keyed under the tenant.
  return createUploader({ storage, maxBytes: 10 * 1024 * 1024, allow: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'], prefix: tenant.toLowerCase().replace(/[^a-z0-9]/g, '') || 'files' });
}

/** Dev inbox at /dev-inbox; use smtpTransport(...) in production. */
export const inbox = state.inbox;
export const mailer = createMailer({
  from: 'portal@example.com',
  transport: inbox,
  templates: {
    invite: inviteEmail,
  },
});

/** SQLite, in memory until SQLITE_PATH names a file in data/, where pledge.config.ts lets the app write. */
export function getDb(): Promise<Database> {
  state.db ??= (async () => {
    const db = await openSqlite(process.env.SQLITE_PATH || ':memory:');
    await runMigrations(db, loadMigrations('migrations'));
    if (demoMode()) await addSampleProjects(db);
    return db;
  })().catch((e) => {
    // The next request tries again.
    state.db = undefined;
    throw e;
  });
  return state.db;
}

/** Development only: a real portal starts empty, and staff create the projects. */
async function addSampleProjects(db: Database): Promise<void> {
  const projects = createRepository(db, Project);
  for (const [tenant, names] of [
    ['acme', [['Website relaunch', 'active', 30], ['Brand guidelines', 'review', 7]]],
    ['globex', [['Mobile app', 'active', 60]]],
  ] as const) {
    const scope = tenantScope(tenant);
    if ((await projects.list(scope, { pageSize: 1 })).total > 0) continue;
    for (const [name, status, dueInDays] of names) {
      await projects.create(scope, { name, status, due_on: new Date(Date.now() + dueInDays * 86_400_000) });
    }
  }
}

export const repos = async () => {
  const db = await getDb();
  return { projects: createRepository(db, Project), files: createRepository(db, ProjectFile), invites: createRepository(db, Invite) };
};

export interface User {
  id: string;
  role: 'member' | 'client_admin' | 'staff';
  tenantId: string;
}

/**
 * Development session: a client admin of "acme" (the switch at the top of
 * the page sets the `demo_tenant` and `demo_role` cookies). Everywhere else
 * every page answers 401 until you add real sign-in: README.md has the code
 * that replaces this function.
 */
export async function currentUser(): Promise<User | null> {
  if (!demoMode()) return null;
  const jar = await cookies();
  const tenantId = jar.demo_tenant === 'globex' ? 'globex' : 'acme';
  const role = jar.demo_role === 'member' || jar.demo_role === 'staff' ? jar.demo_role : 'client_admin';
  return { id: `${tenantId}-${role}`, role, tenantId };
}

/** Signed-in user + tenant scope, or a 401. */
export async function requireContext(): Promise<{ user: User; tenant: TenantScope }> {
  const user = await currentUser();
  if (!user) throw new UnauthorizedError();
  return { user, tenant: tenantScope(user.tenantId) };
}

export async function csrfToken(): Promise<string> {
  return issueFormCsrfToken();
}
