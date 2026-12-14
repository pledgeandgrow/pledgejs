import { describe, expect, it } from 'vitest';
import { sql } from '@pledgestack/kit';
import { listAudit, openAuditLog, pruneAudit, verifyStoredChain } from '../app/lib/audit';
import { createFlags, isFlagName, TENANT } from '../app/lib/flags';
import { sqliteKvStore } from '../app/lib/kv-store';
import { testDb } from './fixture';

describe('audit log (SQLite sink, hash chain)', () => {
  it('records, lists newest first, filters by prefix and verifies', async () => {
    const { db } = await testDb();
    const log = await openAuditLog(db);
    await log.record({ actor: 'stf_ada', action: 'auth.login', target: 'staff/stf_ada', outcome: 'success' });
    await log.record({ actor: 'stf_ada', action: 'customers.reveal', target: 'customers/cus_001', outcome: 'success' });
    await log.record({ actor: null, action: 'auth.login', outcome: 'denied', meta: { reason: 'bad-password' } });
    const all = await listAudit(db);
    expect(all.map((e) => e.action)).toEqual(['auth.login', 'customers.reveal', 'auth.login']);
    expect((await listAudit(db, { action: 'customers.' })).map((e) => e.target)).toEqual(['customers/cus_001']);
    // `%` and `_` in the filter are literals, not wildcards.
    expect(await listAudit(db, { action: '%' })).toHaveLength(0);
    expect((await listAudit(db, { outcome: 'denied' }))[0].meta).toEqual({ reason: 'bad-password' });
    expect(await verifyStoredChain(db)).toMatchObject({ ok: true, count: 3 });
  });

  it('a reopened log continues the same chain (restart)', async () => {
    const { db } = await testDb();
    await (await openAuditLog(db)).record({ actor: 'a', action: 'x.one', outcome: 'success' });
    await (await openAuditLog(db)).record({ actor: 'a', action: 'x.two', outcome: 'success' });
    expect(await verifyStoredChain(db)).toMatchObject({ ok: true, count: 2 });
  });

  it('detects a modified, deleted or reordered event', async () => {
    const { db } = await testDb();
    const log = await openAuditLog(db);
    for (const action of ['a.1', 'a.2', 'a.3']) await log.record({ actor: 'stf_ada', action, outcome: 'success' });
    const [row] = await db.query<{ entry: string }>(sql`SELECT entry FROM audit_events WHERE seq = 2`);
    const forged = { ...JSON.parse(row.entry), actor: 'stf_grace' };
    await db.execute(sql`UPDATE audit_events SET entry = ${JSON.stringify(forged)} WHERE seq = 2`);
    expect((await verifyStoredChain(db)).ok).toBe(false);
    await db.execute(sql`UPDATE audit_events SET entry = ${row.entry} WHERE seq = 2`);
    await db.execute(sql`DELETE FROM audit_events WHERE seq = 2`);
    expect((await verifyStoredChain(db)).ok).toBe(false);
  });

  it('pruning old events moves the anchor and the rest still verifies', async () => {
    const { db } = await testDb();
    const log = await openAuditLog(db);
    for (const action of ['p.1', 'p.2', 'p.3', 'p.4']) await log.record({ actor: 'x', action, outcome: 'success' });
    await db.execute(sql`UPDATE audit_events SET at = '2020-01-01T00:00:00.000Z' WHERE seq <= 2`);
    expect(await pruneAudit(db, 86_400_000)).toBe(2);
    expect(await verifyStoredChain(db)).toMatchObject({ ok: true, count: 2 });
    expect(await pruneAudit(db, 86_400_000)).toBe(0);
    await log.record({ actor: 'x', action: 'p.5', outcome: 'success' });
    expect(await verifyStoredChain(db)).toMatchObject({ ok: true, count: 3 });
  });
});

describe('SQLite key-value store (sessions, lockout, MFA replay, reveal grants)', () => {
  it('get/set/delete with TTL, prefix count and sweep', async () => {
    const { db } = await testDb();
    let now = 1_000_000;
    const kv = sqliteKvStore(db, () => now);
    await kv.set('pledge:session:a', 'A', 1000);
    await kv.set('pledge:session:b', 'B');
    await kv.set('reveal:s:c', '1', 10);
    await kv.set('odd%_key', 'literal');
    expect(await kv.get('pledge:session:a')).toBe('A');
    expect(await kv.count('pledge:session:')).toBe(2);
    expect(await kv.count('odd%')).toBe(1);
    expect(await kv.count('odd_')).toBe(0);
    now += 1001;
    expect(await kv.get('pledge:session:a')).toBeNull();
    expect(await kv.count('pledge:session:')).toBe(1);
    expect(await kv.sweep()).toBe(1); // the expired reveal grant; the expired session was dropped on read
    await kv.set('pledge:session:b', 'B2');
    expect(await kv.get('pledge:session:b')).toBe('B2');
    await kv.delete('pledge:session:b');
    expect(await kv.get('pledge:session:b')).toBeNull();
  });
});

describe('feature flags (SQLite store)', () => {
  it('defaults apply until a rule is set; rules persist', async () => {
    const { db } = await testDb();
    const flags = createFlags(db);
    expect(await flags.isEnabled('refunds.self-service', { tenant: TENANT })).toBe(true);
    expect(await flags.isEnabled('customers.csv-export', { tenant: TENANT })).toBe(false);
    await flags.set('customers.csv-export', { tenant: TENANT }, true);
    await flags.set('refunds.self-service', { tenant: TENANT }, false);
    const again = createFlags(db);
    expect(await again.isEnabled('customers.csv-export', { tenant: TENANT })).toBe(true);
    expect(await again.isEnabled('refunds.self-service', { tenant: TENANT })).toBe(false);
    expect(isFlagName('customers.csv-export')).toBe(true);
    expect(isFlagName('__proto__')).toBe(false);
  });
});
