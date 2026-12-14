/**
 * ROADMAP-2 goal 161: DSAR workflow, end to end over HTTP — an access
 * request and a deletion request, each from submission through identity
 * verification to completion, against a real SQLite database whose tables
 * are kit schemas registered with GDPRManager.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { defineSchema, f, openSqlite, schemaDataCollector, sql, type Database } from '@pledgestack/kit';
import { GDPRManager } from './gdpr';
import { createDsarWorkflow, dsarHandler, type DsarWorkflow } from './dsar';

const Users = defineSchema('users', { id: f.id(), email: f.email().pii(), name: f.string().pii() }, { ownerColumn: 'id' });
const Orders = defineSchema('orders', { id: f.id(), user_id: f.string(), item: f.string(), email: f.email().pii().optional() }, { ownerColumn: 'user_id' });
const Invoices = defineSchema('invoices', { id: f.id(), user_id: f.string(), amount: f.int() }, { ownerColumn: 'user_id' });

let db: Database;
let server: Server;
let origin: string;
let workflow: DsarWorkflow;
let now = Date.parse('2026-12-01T09:00:00Z');
const outbox: Array<{ to: string; code: string; id: string }> = [];

beforeAll(async () => {
  db = await openSqlite();
  await db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL);
    CREATE TABLE orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, item TEXT NOT NULL, email TEXT);
    CREATE TABLE invoices (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, amount INTEGER NOT NULL);
    INSERT INTO users VALUES ('u-ann', 'ann@example.com', 'Ann'), ('u-bob', 'bob@example.com', 'Bob');
    INSERT INTO orders VALUES ('o1', 'u-ann', 'Lamp', 'ann@example.com'), ('o2', 'u-ann', 'Desk', NULL), ('o3', 'u-bob', 'Chair', 'bob@example.com');
    INSERT INTO invoices VALUES ('i1', 'u-ann', 4200), ('i2', 'u-bob', 1500);
  `);
  const gdpr = new GDPRManager();
  gdpr.registerCollector(schemaDataCollector(db, Users));
  gdpr.registerCollector(schemaDataCollector(db, Orders));
  gdpr.registerCollector(schemaDataCollector(db, Invoices, { canDelete: false, retentionReason: 'tax law (10 years)' }));

  workflow = createDsarWorkflow({
    data: gdpr,
    secret: 'dsar-test-secret-0123456789abcdef0123',
    now: () => now,
    findSubject: async (email) => {
      const [u] = await db.query<{ id: string; email: string }>(sql`SELECT id, email FROM users WHERE email = ${email.toLowerCase()}`);
      return u ? { subject: u.id, contact: u.email } : null;
    },
    sendCode: async (to, code, req) => { outbox.push({ to, code, id: req.id }); },
  });
  const handle = dsarHandler(workflow, { basePath: '/privacy/requests' });

  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body: Buffer.concat(chunks) }),
    });
    const response = await handle(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await db.close();
});

/** Requests to the loopback test server only. */
const call = (path: string, init?: RequestInit) =>
  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this test started
  fetch(`${origin}${path}`, init);
const post = (path: string, body: unknown) =>
  call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('goal 161: DSAR workflow (e2e over HTTP)', () => {
  it('access request: submit → verify identity → completed → single-use export of only the subject\'s data', async () => {
    // The requester types an address; the code goes to the address on file.
    const submitted = await post('/privacy/requests', { type: 'access', identifier: 'ANN@example.com' });
    expect(submitted.status).toBe(202);
    const req = await submitted.json() as { id: string; status: string; dueAt: string; verification?: unknown };
    expect(req.status).toBe('awaiting_verification');
    expect(req.dueAt).toBe('2026-12-31T09:00:00.000Z');
    expect(req.verification).toBeUndefined();
    expect(JSON.stringify(req)).not.toMatch(/u-ann|ann@example\.com/);
    const mail = outbox.find((m) => m.id === req.id)!;
    expect(mail.to).toBe('ann@example.com');
    expect(mail.code).toMatch(/^\d{8}$/);

    // Nothing is released before verification; a wrong code is refused.
    expect((await post(`/privacy/requests/${req.id}/download`, { token: 'x' })).status).toBe(404);
    const wrong = await post(`/privacy/requests/${req.id}/verify`, { code: '00000000' === mail.code ? '11111111' : '00000000' });
    expect(wrong.status).toBe(400);

    now += 3_600_000;
    const verified = await post(`/privacy/requests/${req.id}/verify`, { code: mail.code });
    expect(verified.status).toBe(200);
    const done = await verified.json() as { status: string; downloadToken: string; result: { sources: string[]; records: number } };
    expect(done.status).toBe('completed');
    expect(done.result).toEqual({ sources: ['users', 'orders', 'invoices'], records: 4 });
    // The code cannot be used twice.
    expect((await post(`/privacy/requests/${req.id}/verify`, { code: mail.code })).status).toBe(409);

    const download = await post(`/privacy/requests/${req.id}/download`, { token: done.downloadToken });
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toMatch(/attachment/);
    const data = await download.json() as { userId: string; records: Array<{ source: string; id: string; data: Record<string, unknown> }> };
    expect(data.userId).toBe('u-ann');
    expect(data.records.map((r) => `${r.source}/${r.id}`).sort()).toEqual(['invoices/i1', 'orders/o1', 'orders/o2', 'users/u-ann']);
    expect(JSON.stringify(data)).not.toMatch(/bob|Chair/i);
    // Single use.
    expect((await post(`/privacy/requests/${req.id}/download`, { token: done.downloadToken })).status).toBe(410);

    // The status shows the whole history, without the subject or secrets.
    const status = await (await call(`/privacy/requests/${req.id}`)).json() as { status: string; events: Array<{ status: string }> };
    expect(status.status).toBe('completed');
    expect(status.events.map((e) => e.status)).toEqual(['awaiting_verification', 'verified', 'processing', 'completed', 'completed']);
    expect(JSON.stringify(status)).not.toMatch(/u-ann|tokenHash|codeHash/);
  });

  it('deletion request: submit → verify identity → completed; owned rows are gone, legal holds stay, others untouched', async () => {
    const submitted = await post('/privacy/requests', { type: 'deletion', identifier: 'ann@example.com' });
    const req = await submitted.json() as { id: string };
    const { code } = outbox.find((m) => m.id === req.id)!;
    const verified = await post(`/privacy/requests/${req.id}/verify`, { code });
    expect(verified.status).toBe(200);
    const done = await verified.json() as { status: string; result: unknown; downloadToken?: string };
    expect(done.status).toBe('completed');
    expect(done.downloadToken).toBeUndefined();
    expect(done.result).toEqual({ purgedSources: ['users', 'orders'], retainedSources: ['invoices'], retentionReason: 'tax law (10 years)' });

    expect(await db.query(sql`SELECT id FROM users ORDER BY id`)).toEqual([{ id: 'u-bob' }]);
    expect(await db.query(sql`SELECT id FROM orders ORDER BY id`)).toEqual([{ id: 'o3' }]);
    expect(await db.query(sql`SELECT id FROM invoices ORDER BY id`)).toEqual([{ id: 'i1' }, { id: 'i2' }]);
  });

  it('an unknown identifier gets the same answer and no code; it can never be verified', async () => {
    const before = outbox.length;
    const res = await post('/privacy/requests', { type: 'deletion', identifier: 'nobody@example.com' });
    expect(res.status).toBe(202);
    const req = await res.json() as { id: string; status: string };
    expect(req.status).toBe('awaiting_verification');
    expect(outbox.length).toBe(before);
    expect((await post(`/privacy/requests/${req.id}/verify`, { code: '12345678' })).status).toBe(400);
  });

  it('codes expire after a day or five wrong guesses; bad input is rejected', async () => {
    const a = await (await post('/privacy/requests', { type: 'access', identifier: 'bob@example.com' })).json() as { id: string };
    for (let i = 0; i < 5; i++) await post(`/privacy/requests/${a.id}/verify`, { code: 'nope' });
    expect((await (await call(`/privacy/requests/${a.id}`)).json() as { status: string }).status).toBe('expired');

    const b = await (await post('/privacy/requests', { type: 'access', identifier: 'bob@example.com' })).json() as { id: string };
    const { code } = outbox.find((m) => m.id === b.id)!;
    now += 25 * 3_600_000;
    expect((await post(`/privacy/requests/${b.id}/verify`, { code })).status).toBe(409);

    expect((await post('/privacy/requests', { type: 'rectify', identifier: 'x' })).status).toBe(400);
    expect((await call('/privacy/requests', { method: 'POST', body: 'type=access' })).status).toBe(415);
    expect((await call('/privacy/requests/not-a-uuid')).status).toBe(404);
    expect(() => createDsarWorkflow({ data: new GDPRManager(), secret: 'short', findSubject: async () => null, sendCode: async () => {} })).toThrow(/32 characters/);
  });

  it('lists open requests past their deadline', async () => {
    const r = await (await post('/privacy/requests', { type: 'access', identifier: 'bob@example.com' })).json() as { id: string };
    const { code } = outbox.find((m) => m.id === r.id)!;
    expect(await workflow.overdue()).toEqual([]);
    // Verified but its processing failed and nobody completed it — say the store kept it "verified".
    const rec = (await workflow.store.get(r.id))!;
    rec.status = 'verified';
    rec.verification.codeHash = null;
    await workflow.store.put(rec);
    now += 31 * 86_400_000;
    expect((await workflow.overdue()).map((x) => x.id)).toContain(r.id);
    expect(code).toMatch(/^\d{8}$/);
  });
});
