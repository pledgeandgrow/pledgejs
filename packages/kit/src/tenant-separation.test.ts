/** ROADMAP-5 goal 530: two tenants find nothing of each other beside the tables either. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installRequestScope } from 'pledgestack-shared';
import { MemoryAuditSink, createAuditLog } from './audit';
import { loadTable } from './data-table';
import { openSqlite, sql } from './db';
import { schemaDataCollector } from './gdpr';
import { createQueue, memoryJobBackend, type JobBackend } from './jobs';
import { jobRetryAction, loadJobsDashboard } from './jobs-dashboard';
import { createNotifications, memoryNotificationStore } from './notifications';
import { createWebhookSender } from './outbound-webhooks';
import { definePermissions } from './permissions';
import { createRealtime, type RealtimeSocket } from './realtime';
import { defineSchema, f } from './schema';
import { sqlJobBackend } from './sql-jobs';
import { sqlAuditLog } from './sql-stores';
import { exportRows } from './table-export';
import { createRepository, tenantScope, TenantScopeError } from './tenancy';
import { runAsTenant } from './tenant-run';
import { createResumableUploads } from './upload-resumable';
import { createUploader, downloadHandler, memoryStorage, signDownloadUrl, tenantFolder, tenantStorage, verifyDownloadUrl } from './uploads';

const acme = tenantScope('acme');
const globex = tenantScope('globex');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const secret = 's'.repeat(40);
const permissions = definePermissions({ permissions: ['notes.read', 'jobs.retry'] as const, roles: { admin: ['*'] } });
const Note = defineSchema('sep_notes', { id: f.id(), body: f.string({ max: 200 }) }, { tenantColumn: 'tenant_id', ownerColumn: 'owner_id' });

const backends: Array<[string, () => Promise<JobBackend>]> = [
  ['in memory', async () => memoryJobBackend()],
  ['in the database', async () => sqlJobBackend(await openSqlite())],
];

afterEach(() => vi.restoreAllMocks());

describe('two tenants share nothing (ROADMAP-5 goal 530)', () => {
  it('uploads: each has a folder of its own, and a view of the storage that ends there', async () => {
    const storage = memoryStorage();
    const mine = await createUploader({ storage, tenant: acme, prefix: 'avatars' }).accept({ bytes: PNG });
    const theirs = await createUploader({ storage }).accept({ bytes: PNG }, { tenant: globex });
    expect(mine.key.startsWith(`${tenantFolder(acme)}/avatars/`)).toBe(true);
    expect(theirs.key.startsWith(`${tenantFolder(globex)}/`)).toBe(true);
    // Ids that differ only in signs or case do not share a folder.
    expect(new Set(['a-b', 'ab', 'AB', 'a_b'].map((id) => tenantFolder(tenantScope(id)))).size).toBe(4);

    const view = tenantStorage(storage, acme);
    expect((await view.get(mine.key))?.contentType).toBe('image/png');
    expect(await view.get(theirs.key)).toBeNull();
    await view.delete(theirs.key);
    expect(await storage.get(theirs.key)).not.toBeNull();
    await expect(view.put(theirs.key, PNG, { contentType: 'image/png' })).rejects.toThrow(TenantScopeError);
  });

  it('resumable uploads: the same person in another tenant does not find the upload', async () => {
    const storage = memoryStorage();
    const uploads = createResumableUploads({ uploader: createUploader({ storage }) });
    const start = await uploads.handle(new Request('http://x/uploads', { method: 'POST', body: JSON.stringify({ size: PNG.length }) }), { owner: 'u1', tenant: acme });
    const { id } = (await start.json()) as { id: string };
    const send = () => new Request(`http://x/uploads/${id}`, { method: 'PATCH', body: PNG, headers: { 'upload-offset': '0' } });
    expect((await uploads.handle(send(), { owner: 'u1', tenant: globex })).status).toBe(404);
    expect((await uploads.handle(send(), { owner: 'u1' })).status).toBe(404);
    const done = (await (await uploads.handle(send(), { owner: 'u1', tenant: acme })).json()) as { object: { key: string } };
    expect(done.object.key.startsWith(tenantFolder(acme))).toBe(true);
  });

  it('signed links: a link of one tenant opens nothing for the other', async () => {
    const storage = memoryStorage();
    const { key } = await createUploader({ storage, tenant: acme }).accept({ bytes: PNG });
    const link = signDownloadUrl(key, { secret, tenant: acme });
    const open = (tenant: typeof acme | null) => downloadHandler(storage, { secret, tenant: () => tenant })(new Request(`http://x${link}`));
    expect((await open(acme)).status).toBe(200);
    expect((await open(globex)).status).toBe(403);
    expect((await open(null)).status).toBe(403);
    // A handler that does not ask who is there opens it for nobody.
    expect((await downloadHandler(storage, { secret })(new Request(`http://x${link}`))).status).toBe(403);
    expect(verifyDownloadUrl(link, { secret })).toBeNull();
    // Nor can a link be made for the other tenant's file, or without saying whose it is.
    expect(() => signDownloadUrl(key, { secret, tenant: globex })).toThrow(/another tenant/);
    expect(() => signDownloadUrl(key, { secret })).toThrow(/pass \{ tenant \}/);
  });

  it.each(backends)('jobs %s: run as their tenant, are listed and retried by it only, and may use the same key', async (_name, make) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const queue = createQueue({ backend: await make() });
    const ran: Array<[string, string | undefined]> = [];
    const { currentTenants } = await import('pledgestack-shared');
    const job = queue.job<{ n: number }>('report', (_p, record) => {
      ran.push([currentTenants().join(), record.tenant]);
      throw new Error(`secret of ${record.tenant}`);
    }, { attempts: 1 });
    const a = await job.enqueue({ n: 1 }, { key: 'monthly', tenant: acme });
    const b = await runAsTenant(globex, () => job.enqueue({ n: 2 }, { key: 'monthly' }));
    const none = await job.enqueue({ n: 3 }, { key: 'monthly' });
    expect(new Set([a, b, none]).size).toBe(3);
    await queue.drain();
    expect(ran.sort()).toEqual([['', undefined], ['acme', 'acme'], ['globex', 'globex']]);

    const shown = async (tenant?: Parameters<typeof loadJobsDashboard>[1]) => (await loadJobsDashboard(queue, tenant)).deadLetters.map((j) => j.lastError).sort();
    expect(await shown({ tenant: acme })).toEqual(['secret of acme']);
    // Without a word it is the tenant of the request.
    expect(await runAsTenant(globex, () => shown())).toEqual(['secret of globex']);
    expect(await shown({ tenant: 'all' })).toHaveLength(3);
    await expect(runAsTenant(acme, () => { tenantScope('globex'); return shown(); })).rejects.toThrow(/say whose jobs/);

    const user = { id: 'u', role: 'admin' };
    const audit = createAuditLog({ sinks: [new MemoryAuditSink()] });
    const retry = jobRetryAction({ queue, permissions, permission: 'jobs.retry', audit });
    expect(await retry.run({ id: b }, { user, tenant: acme })).toMatchObject({ ok: false, status: 409 });
    expect((await queue.backend.get(b))?.status).toBe('failed');
    expect(await retry.run({ id: a }, { user, tenant: acme })).toMatchObject({ ok: true });
    expect(await jobRetryAction({ queue, permissions, permission: 'jobs.retry', audit, tenant: 'all' }).run({ id: b }, { user, tenant: acme })).toMatchObject({ ok: true });
  });

  it('jobs: a table from before jobs had a tenant gets the column, once', async () => {
    const db = await openSqlite();
    await db.exec('CREATE TABLE "pledge_jobs" ("id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "payload" TEXT NOT NULL, "attempts" INTEGER NOT NULL, "max_attempts" INTEGER NOT NULL, "run_at" BIGINT NOT NULL, "status" TEXT NOT NULL, "last_error" TEXT, "created_at" BIGINT NOT NULL, "updated_at" BIGINT NOT NULL);');
    await db.exec(`INSERT INTO pledge_jobs VALUES ('old', 'x', 'null', 0, 1, 0, 'failed', NULL, 0, 0);`);
    for (let i = 0; i < 2; i++) {
      const queue = createQueue({ backend: sqlJobBackend(db) });
      await queue.job(`y${i}`, () => undefined).enqueue(null, { tenant: acme });
      expect((await queue.list({ tenant: 'acme' })).map((j) => j.tenant)).toEqual(Array(i + 1).fill('acme'));
      expect(await queue.list()).toHaveLength(i + 2);
    }
  });

  it('jobs: a request that runs the queue does not come to work for the tenants of the jobs', async () => {
    const slots = new Map<string, unknown>();
    installRequestScope((key, init) => { if (!slots.has(key)) slots.set(key, init()); return slots.get(key) as never; });
    try {
      const { currentTenants } = await import('pledgestack-shared');
      const queue = createQueue();
      const job = queue.job('x', () => undefined);
      await job.enqueue(null, { tenant: globex });
      tenantScope('acme');
      await queue.drain();
      expect(currentTenants()).toEqual(['acme']);
    } finally {
      installRequestScope(() => null);
    }
  });

  it('tables: exports, search, and the data of one person', async () => {
    const db = await openSqlite();
    await db.exec(Note.createTableSql('sqlite'));
    for (const [t, body] of [['acme', 'plan of acme'], ['globex', 'plan of globex']] as const) {
      await db.execute(sql`INSERT INTO sep_notes (tenant_id, owner_id, id, body) VALUES (${t}, ${'u1'}, ${`n-${t}`}, ${body})`);
    }
    const repo = createRepository(db, Note);
    expect((await repo.list(acme, { q: 'plan', searchFields: ['body'] })).rows.map((r) => r.body)).toEqual(['plan of acme']);
    expect((await repo.list(acme, { q: 'globex', searchFields: ['body'] })).total).toBe(0);
    expect((await repo.list(acme, { filters: { id: 'n-globex' } })).total).toBe(0);
    const rows = [];
    for await (const row of exportRows(repo, acme, { sort: 'id', dir: 'asc', q: '' })) rows.push(row.body);
    expect(rows).toEqual(['plan of acme']);
    const table = { sort: 'id', dir: 'asc', q: '', page: 1, pageSize: 10 } as const;
    for (const format of ['html', 'csv'] as const) {
      expect((await loadTable(repo, acme, { ...table, format })).rows.map((r) => r.body), format).toEqual(['plan of acme']);
    }

    expect(await schemaDataCollector(db, Note).export('u1')).toHaveLength(2);
    const one = schemaDataCollector(db, Note, { tenant: acme });
    expect((await one.export('u1')).map((r) => r.id)).toEqual(['n-acme']);
    expect(await one.delete('u1')).toBe(1);
    expect(await repo.get(globex, 'n-globex')).not.toBeNull();
  });

  it('notifications: nobody reads, counts or clears those of another tenant, even with the same user id', async () => {
    const n = createNotifications({ store: memoryNotificationStore(), permissions, resolveUser: async (_t, id) => ({ id, role: 'admin' }) });
    await n.notify({ tenant: globex, to: ['u1'], type: 'x', title: 'Only globex', permission: 'notes.read' });
    const [theirs] = (await n.inbox({ user: { id: 'u1' }, tenant: globex } as never)).items;
    expect(theirs?.title).toBe('Only globex');
    const reader = { user: { id: 'u1' }, tenant: acme } as never;
    expect(await n.inbox(reader)).toMatchObject({ items: [], unread: 0 });
    expect(await n.markRead(reader, theirs!.id)).toBe(false);
    expect(await n.markAllRead(reader)).toBe(0);
  });

  it('realtime: a message reaches the subscribers of its tenant only', async () => {
    const live = createRealtime({ authenticate: ({ headers }) => ({ user: { id: 'u1' }, tenant: tenantScope(headers['x-t']!) }), channels: { orders: {} } });
    const got: Record<string, string[]> = { acme: [], globex: [] };
    for (const t of ['acme', 'globex']) {
      const ws: RealtimeSocket = { id: t, send: (d) => { got[t]!.push(d); }, close: () => undefined, meta: { url: new URL('http://x/'), headers: { 'x-t': t }, query: {} } };
      await live.route.onOpen(ws);
      live.route.onMessage(ws, { type: 'text', data: JSON.stringify({ type: 'subscribe', channel: 'orders' }) });
      live.route.onMessage(ws, { type: 'text', data: JSON.stringify({ type: 'subscribe', channel: 'orders', tenant: 'globex' }) });
    }
    await vi.waitFor(() => expect(live.subscriberCount(globex, 'orders')).toBe(1));
    expect(live.publish(globex, 'orders', { total: 42 })).toBe(1);
    expect(got.acme!.join()).not.toContain('42');
    expect(got.acme!.join()).toContain('forbidden');
    expect(got.globex!.join()).toContain('42');
    expect(live.publish(null, 'orders', 1)).toBe(0);
  });

  it('webhooks and the audit log', async () => {
    const queue = createQueue();
    const sent = vi.fn(async () => new Response('ok'));
    const sender = createWebhookSender({ queue, fetch: sent as never });
    const theirs = await sender.addEndpoint({ tenantId: 'globex', url: 'https://hooks.example.com/in', events: ['*'] });
    expect(await sender.send('acme', 'order.paid', {})).toEqual([]);
    await sender.send('globex', 'order.paid', {});
    expect((await queue.list())[0]?.tenant).toBe('globex');
    await queue.drain();
    expect(await sender.deliveries(theirs.id)).toHaveLength(1);
    expect(await runAsTenant(acme, () => sender.deliveries(theirs.id))).toEqual([]);
    await expect(runAsTenant(acme, () => sender.rotateSecret(theirs.id))).rejects.toThrow(TenantScopeError);

    const log = sqlAuditLog(await openSqlite());
    for (const tenant of ['acme', 'globex', undefined]) await log.record({ actor: 'u1', action: 'x', target: tenant ?? 'none', outcome: 'success', ...(tenant ? { tenant } : {}) });
    expect((await log.list({ tenant: 'acme' })).map((e) => e.target)).toEqual(['acme']);
    expect(await log.list()).toHaveLength(3);
  });
});
