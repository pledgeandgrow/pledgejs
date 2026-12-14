import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { sql } from '@pledgestack/kit';
import { loadConfig } from '../app/lib/config';
import { Customer, Order, Refund, Staff } from '../app/lib/schema';
import { databaseCheck } from '../app/lib/db';
import { testDb } from './fixture';

const KEY = `k1:${randomBytes(32).toString('base64')}`;
const SECRET = randomBytes(32).toString('hex');

describe('configuration', () => {
  it('requires a long session secret and field keys', () => {
    expect(() => loadConfig({ OPS_FIELD_KEYS: KEY })).toThrow();
    expect(() => loadConfig({ PLEDGE_SESSION_SECRET: 'short', OPS_FIELD_KEYS: KEY })).toThrow(/32/);
    expect(() => loadConfig({ PLEDGE_SESSION_SECRET: SECRET })).toThrow();
    expect(() => loadConfig({ PLEDGE_SESSION_SECRET: SECRET, OPS_FIELD_KEYS: 'nokeyid' })).toThrow(/id:base64key/);
    expect(() => loadConfig({ PLEDGE_SESSION_SECRET: SECRET, OPS_FIELD_KEYS: KEY, OPS_RETENTION_EVERY_MS: '-1' })).toThrow(/positive/);
  });

  it('defaults and key rotation', async () => {
    const c = loadConfig({ PLEDGE_SESSION_SECRET: SECRET, OPS_FIELD_KEYS: `${KEY},k0:${randomBytes(32).toString('base64')}` });
    expect(c.dbPath).toBe('data/ops.sqlite');
    expect(c.seed).toBe('none');
    expect(c.serviceName).toBe('ops-console');
    expect(await c.keyring.currentKeyId()).toBe('k1');
    // The secret never prints or serialises by accident.
    expect(() => String(c.sessionSecret)).toThrow(/primitive/);
    expect(c.sessionSecret.reveal()).toBe(SECRET);
    expect(() => JSON.stringify(c)).toThrow(/cannot be serialized/);
  });
});

describe('schema and migrations agree', () => {
  it('every schema column exists in its table', async () => {
    const { db } = await testDb();
    for (const schema of [Staff, Customer, Order, Refund]) {
      const cols = (await db.query<{ name: string }>(sql`SELECT name FROM pragma_table_info(${schema.name})`)).map((c) => c.name);
      for (const field of Object.keys(schema.fields)) expect(cols, `${schema.name}.${field}`).toContain(field);
    }
    expect(await databaseCheck(db)).toEqual({ ok: true, detail: 'quick_check ok' });
  });

  it('foreign keys are enforced', async () => {
    const { db } = await testDb();
    await expect(db.execute(sql`INSERT INTO orders (id, customer_id, number, total, refunded, status, placed_at) VALUES ('o', 'missing', '#1', 1, 0, 'paid', '2026-01-01')`)).rejects.toThrow(/FOREIGN KEY/);
  });
});
