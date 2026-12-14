import { describe, expect, it } from 'vitest';
import { sql } from '@pledgestack/kit';
import { applyRetention, customerView, eraseCustomer, gdprFor, getCustomer, grantReveal, hasReveal } from '../app/lib/customers';
import { sqliteKvStore } from '../app/lib/kv-store';
import { testDb, testKeyring } from './fixture';

describe('customer PII', () => {
  it('phone and address are encrypted at rest, name and email readable only through the repository', async () => {
    const { db, keyring } = await testDb({ seed: true });
    const [raw] = await db.query<{ phone: string; address: string }>(sql`SELECT phone, address FROM customers WHERE id = 'cus_001'`);
    expect(raw.phone).not.toMatch(/202 555/);
    expect(raw.address).not.toMatch(/Example Street/);
    const c = (await getCustomer(db, keyring, 'cus_001'))!;
    expect(c.phone).toMatch(/^\+1 202 555 01\d\d$/);
    // A different key cannot read them.
    await expect(getCustomer(db, testKeyring(), 'cus_001')).rejects.toThrow();
  });

  it('views are masked unless revealed; erased customers show nothing', async () => {
    const { db, keyring } = await testDb({ seed: true });
    const c = (await getCustomer(db, keyring, 'cus_002'))!;
    const masked = customerView(c, false);
    expect(masked.masked).toBe(true);
    expect(masked.email).not.toContain(c.email!);
    expect(masked.phone).toMatch(/^•+\d\d$/);
    const shown = customerView(c, true);
    expect(shown.email).toBe(c.email);
    await eraseCustomer(db, keyring, c.id);
    const erased = customerView((await getCustomer(db, keyring, c.id))!, true);
    expect(erased.erased).toBe(true);
    expect(erased.email).toBe('[erased]');
  });

  it('reveal grants are per session and per customer, and expire', async () => {
    const { db } = await testDb();
    let now = 5_000_000;
    const kv = sqliteKvStore(db, () => now);
    await grantReveal(kv, 'sess-1', 'cus_001', 1000);
    expect(await hasReveal(kv, 'sess-1', 'cus_001')).toBe(true);
    expect(await hasReveal(kv, 'sess-1', 'cus_002')).toBe(false);
    expect(await hasReveal(kv, 'sess-2', 'cus_001')).toBe(false);
    expect(await hasReveal(kv, undefined, 'cus_001')).toBe(false);
    now += 1001;
    expect(await hasReveal(kv, 'sess-1', 'cus_001')).toBe(false);
  });
});

describe('GDPR export and erasure', () => {
  it('export contains the profile (decrypted), orders and refunds', async () => {
    const { db, keyring } = await testDb({ seed: true });
    const data = await gdprFor(db, keyring).exportData('cus_001');
    const text = JSON.stringify(data);
    expect(text).toContain('@example.com');
    expect(text).toMatch(/202 555 01\d\d/);
    expect(text).toContain('ord_1001');
    expect(text).toContain('ref_seed_1');
  });

  it('erasure nulls personal columns, keeps financial records, is idempotent', async () => {
    const { db, keyring } = await testDb({ seed: true });
    await eraseCustomer(db, keyring, 'cus_001');
    await eraseCustomer(db, keyring, 'cus_001');
    const [row] = await db.query<Record<string, unknown>>(sql`SELECT name, email, phone, address, erased_at FROM customers WHERE id = 'cus_001'`);
    expect(row).toMatchObject({ name: null, email: null, phone: null, address: null });
    expect(row.erased_at).toBeTruthy();
    const [{ n }] = await db.query<{ n: number }>(sql`SELECT COUNT(*) AS n FROM orders WHERE customer_id = 'cus_001'`);
    expect(Number(n)).toBeGreaterThan(0);
    const [{ r }] = await db.query<{ r: number }>(sql`SELECT COUNT(*) AS r FROM refunds WHERE customer_id = 'cus_001'`);
    expect(Number(r)).toBe(1);
  });
});

describe('retention', () => {
  it('anonymises customers not seen for three years and drops expired key-value rows', async () => {
    const { db, keyring } = await testDb({ seed: true });
    await db.execute(sql`UPDATE customers SET last_seen_at = '2020-01-01T00:00:00.000Z' WHERE id = 'cus_005'`);
    await db.execute(sql`INSERT INTO kv_store (key, value, expires_at) VALUES ('old', 'x', 1)`);
    const results = await applyRetention(db);
    expect(results.length).toBeGreaterThan(0);
    const c5 = customerView((await getCustomer(db, keyring, 'cus_005'))!, true);
    expect(c5.erased).toBe(true);
    expect(customerView((await getCustomer(db, keyring, 'cus_006'))!, true).erased).toBe(false);
    expect(await db.query(sql`SELECT key FROM kv_store WHERE key = 'old'`)).toHaveLength(0);
    const [{ n }] = await db.query<{ n: number }>(sql`SELECT COUNT(*) AS n FROM retention_runs`);
    expect(Number(n)).toBe(1);
  });
});
