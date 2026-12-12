import { cookies } from 'pledgestack/server';
import { secretFromEnv } from '@pledgestack/secret';
import {
  createAuditLog, createMailer, createRepository, createUploader, defineEmail, devInbox, issueCsrfToken, localDiskStorage,
  MemoryAuditSink, memoryStorage, openSqlite, runMigrations, tenantScope, UnauthorizedError,
  type Database, type StorageDriver, type TenantScope,
} from '@pledgestack/kit';
import { Invite, Project, ProjectFile } from './schema';

export const auditLog = createAuditLog({ sinks: [new MemoryAuditSink()] });

/** Uploaded files: local disk when UPLOAD_DIR is set, memory otherwise. Swap for S3/R2 by implementing StorageDriver. */
export const storage: StorageDriver = process.env.UPLOAD_DIR ? localDiskStorage(process.env.UPLOAD_DIR) : memoryStorage();

/** Downloads are signed, short-lived URLs — no guessable public file paths. */
export function downloadSecret(): string {
  let secret = '';
  try {
    secret = secretFromEnv('DOWNLOAD_URL_SECRET').reveal();
  } catch {
    /* not set */
  }
  if (secret.length >= 32) return secret;
  if (process.env.NODE_ENV === 'production') throw new Error('DOWNLOAD_URL_SECRET (>= 32 chars) is required in production');
  return 'development-only-download-secret-change-me';
}

export function uploaderFor(tenant: string) {
  // Images and PDFs, content-sniffed, 10 MiB max, keyed under the tenant.
  return createUploader({ storage, maxBytes: 10 * 1024 * 1024, allow: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'], prefix: tenant.toLowerCase().replace(/[^a-z0-9]/g, '') || 'files' });
}

/** Dev inbox at /dev-inbox; use smtpTransport(...) in production. */
export const inbox = devInbox();
export const mailer = createMailer({
  from: 'portal@example.com',
  transport: inbox,
  templates: {
    invite: defineEmail<{ org: string; url: string }>({
      subject: (p) => `You're invited to the ${p.org} client portal`,
      text: (p) => `Join the ${p.org} portal: ${p.url}\n\nThis link expires in 7 days.`,
    }),
  },
});

let ready: Promise<Database> | undefined;

export function getDb(): Promise<Database> {
  ready ??= (async () => {
    const db = await openSqlite(process.env.SQLITE_PATH ?? ':memory:');
    await runMigrations(db, [
      { id: '0001_projects', sql: `${Project.createTableSql(db.dialect)};` },
      { id: '0002_project_files', sql: `${ProjectFile.createTableSql(db.dialect)};` },
      { id: '0003_invites', sql: `${Invite.createTableSql(db.dialect)};` },
    ]);
    const projects = createRepository(db, Project);
    for (const [tenant, names] of [['acme', ['Website relaunch', 'Brand guidelines']], ['globex', ['Mobile app']]] as const) {
      const scope = tenantScope(tenant);
      if ((await projects.list(scope, { pageSize: 1 })).total === 0) {
        for (const name of names) await projects.create(scope, { name, status: 'active' });
      }
    }
    return db;
  })();
  return ready;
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
 * Development session: a client admin of "acme" (`demo_tenant=globex`,
 * `demo_role=member` cookies switch). Disabled in production — run
 * `pledge add auth` for real sign-in.
 */
export async function requireContext(): Promise<{ user: User; tenant: TenantScope }> {
  if (process.env.NODE_ENV === 'production') throw new UnauthorizedError();
  const jar = await cookies();
  const tenantId = jar.demo_tenant === 'globex' ? 'globex' : 'acme';
  const role = jar.demo_role === 'member' || jar.demo_role === 'staff' ? jar.demo_role : 'client_admin';
  return { user: { id: `${tenantId}-${role}`, role, tenantId }, tenant: tenantScope(tenantId) };
}

export async function csrfToken(): Promise<string> {
  const jar = await cookies();
  if (typeof jar.__pledge_csrf === 'string' && /^[a-f0-9]{64}$/.test(jar.__pledge_csrf)) return jar.__pledge_csrf;
  const { token } = issueCsrfToken();
  cookies((c) => c.set('__pledge_csrf', token, { path: '/', sameSite: 'lax', httpOnly: true }));
  return token;
}
