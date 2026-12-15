/**
 * Field retention, purpose-bound reads, crypto-shredding and Postgres
 * row-level security (the privacy and tenant-isolation features of the kit).
 * Retention and crypto-shredding run against real SQLite (node:sqlite).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import { openSqlite, postgresAdapter, sql, type Database } from './db';
import { defineSchema, f, parseDuration } from './schema';
import { createRepository, GLOBAL_SCOPE, tenantScope, TenantScopeError } from './tenancy';
import { fieldRetentionStatements, fieldRetentionSummary, runFieldRetention, scheduleFieldRetention } from './field-retention';
import { definePurposes, fieldsForPurpose, PurposeError, purposeSummary, readAllForPurpose, readForPurpose, unboundPiiFields } from './purpose';
import {
  isShredEncrypted, kmsKeyWrapper, memorySubjectKeyStore, sqlSubjectKeyStore, staticKeyWrapper, SubjectKeyError, subjectKeys, subjectKeyTablesSql,
  SUBJECT_KEYS_TABLE, SUBJECT_SHREDS_TABLE,
} from './crypto-shred';
import { dropRlsStatements, RLS_POLICY_NAME, RLS_TENANT_SETTING, rlsDoctor, rlsSql, rlsStatements, withTenant } from './rls';

const DAY = 86_400_000;

const Customers = defineSchema('customers', {
  id: f.id(),
  name: f.string(),
  email: f.email().pii().optional().retain('2y').purpose('account', 'billing'),
  phone: f.string().pii().optional().retain('30d').purpose('support'),
  notes: f.text().pii().optional().retain('30d'),
  created_at: f.date(),
}, { ownerColumn: 'user_id', retentionColumn: 'created_at' });

let db: Database;
beforeEach(async () => { db = await openSqlite(':memory:'); });
afterEach(async () => { await db.close(); });

describe('field retention: f.email().pii().retain("2y")', () => {
  const now = Date.UTC(2026, 11, 14);
  const insert = async (name: string, ageDays: number) => {
    await db.execute(sql`INSERT INTO "customers" ("user_id", "id", "name", "email", "phone", "notes", "created_at") VALUES (${`u-${name}`}, ${name}, ${name}, ${`${name}@example.com`}, ${'555'}, ${'note'}, ${new Date(now - ageDays * DAY).toISOString()})`);
  };
  const rows = () => db.query<{ id: string; name: string; email: string | null; phone: string | null; notes: string | null }>(sql`SELECT * FROM "customers" ORDER BY "id"`);

  beforeEach(async () => {
    await db.exec(Customers.createTableSql('sqlite'));
    await insert('fresh', 5);
    await insert('month', 45);
    await insert('old', 800);
  });

  it('parses durations and rejects bad ones', () => {
    expect(parseDuration('2y')).toBe(730 * DAY);
    expect(parseDuration('12h')).toBe(43_200_000);
    for (const bad of ['', '2', '0d', '-1d', '2 years', '1.5d']) expect(() => parseDuration(bad)).toThrow(/invalid duration/);
  });

  it('refuses a schema that could not honour the period', () => {
    expect(() => defineSchema('a', { id: f.id(), email: f.email().optional().retain('1y') })).toThrow(/retentionColumn/);
    expect(() => defineSchema('a', { id: f.id(), email: f.email().optional().retain('1y'), at: f.string() }, { retentionColumn: 'at' })).toThrow(/f\.date\(\)/);
    expect(() => defineSchema('a', { id: f.id(), email: f.email().retain('1y'), at: f.date() }, { retentionColumn: 'at' })).toThrow(/\.optional\(\)/);
    expect(() => defineSchema('a', { id: f.id(), at: f.date().optional().retain('1y') }, { retentionColumn: 'at' })).toThrow(/cannot itself/);
  });

  it('erases each value when its own period ends and keeps the row', async () => {
    const results = await runFieldRetention(db, [Customers], { now });
    expect(results).toEqual([
      { table: 'customers', fields: ['phone', 'notes'], keep: '30d', cutoff: new Date(now - 30 * DAY).toISOString(), rows: 2 },
      { table: 'customers', fields: ['email'], keep: '2y', cutoff: new Date(now - 730 * DAY).toISOString(), rows: 1 },
    ]);
    expect(await rows()).toEqual([
      expect.objectContaining({ id: 'fresh', name: 'fresh', email: 'fresh@example.com', phone: '555', notes: 'note' }),
      expect.objectContaining({ id: 'month', name: 'month', email: 'month@example.com', phone: null, notes: null }),
      expect.objectContaining({ id: 'old', name: 'old', email: null, phone: null, notes: null }),
    ]);
  });

  it('a second run touches nothing', async () => {
    await runFieldRetention(db, [Customers], { now });
    expect((await runFieldRetention(db, [Customers], { now })).map((r) => r.rows)).toEqual([0, 0]);
  });

  it('the erased row still reads back through the repository', async () => {
    await runFieldRetention(db, [Customers], { now });
    const old = await createRepository(db, Customers).get(GLOBAL_SCOPE, 'old');
    expect(old).toMatchObject({ id: 'old', name: 'old' });
    expect(old?.email ?? null).toBeNull();
  });

  it('builds parameterised statements for Postgres', () => {
    const [short] = fieldRetentionStatements(Customers, 'postgres', now);
    expect(short.query.toPostgres().text).toBe('UPDATE "customers" SET "phone" = NULL, "notes" = NULL WHERE "created_at" < $1 AND ("phone" IS NOT NULL OR "notes" IS NOT NULL)');
    expect(short.query.toPostgres().values).toEqual([new Date(now - 30 * DAY)]);
  });

  it('one failing table does not stop the others, and the error names it', async () => {
    const Missing = defineSchema('missing_table', { id: f.id(), x: f.string().optional().retain('1d'), at: f.date() }, { retentionColumn: 'at' });
    const err = await runFieldRetention(db, [Missing, Customers], { now }).catch((e) => e);
    expect(err.message).toMatch(/missing_table \(x\)/);
    expect(err.results).toHaveLength(2);
    expect((await rows())[2].email).toBeNull();
  });

  it('summarises what is kept and for how long', () => {
    expect(fieldRetentionSummary([Customers])).toEqual([
      { table: 'customers', field: 'email', keep: '2y', countedFrom: 'created_at' },
      { table: 'customers', field: 'phone', keep: '30d', countedFrom: 'created_at' },
      { table: 'customers', field: 'notes', keep: '30d', countedFrom: 'created_at' },
    ]);
  });

  it('the scheduler runs at once, reports results and stops', async () => {
    const seen: number[] = [];
    const s = scheduleFieldRetention(db, [Customers], { now: () => now, onResult: (r) => seen.push(r.reduce((n, x) => n + x.rows, 0)) });
    await s.idle();
    s.stop();
    expect(seen).toEqual([3]);
    expect(() => scheduleFieldRetention(db, [Customers], { everyMs: 10 })).toThrow(/at least 1000/);
  });
});

describe('purpose-bound access: a read names its purpose', () => {
  const purposes = definePurposes({
    account: { description: 'Run the customer account', legalBasis: 'contract' },
    billing: { description: 'Invoices and payment', legalBasis: 'contract' },
    support: { description: 'Answer support requests', legalBasis: 'legitimate-interests' },
    marketing: { description: 'Newsletters', legalBasis: 'consent' },
  });
  const Lead = defineSchema('leads', {
    id: f.id(),
    name: f.string(),
    email: f.email().pii().purpose('account', 'marketing'),
    phone: f.string().pii().purpose('support'),
  }, { ownerColumn: 'user_id' });
  const row = { id: '1', user_id: 'u1', name: 'Ada', email: 'ada@example.com', phone: '555' };

  it('returns only the fields listed for the purpose; the others are absent, not null', async () => {
    expect(await readForPurpose(Lead, row, 'support', { purposes })).toEqual({ id: '1', user_id: 'u1', name: 'Ada', phone: '555' });
    expect(await readForPurpose(Lead, row, 'billing', { purposes })).toEqual({ id: '1', user_id: 'u1', name: 'Ada' });
    expect(fieldsForPurpose(Lead, 'account')).toEqual(['id', 'name', 'email']);
  });

  it('refuses an undeclared or malformed purpose', async () => {
    await expect(readForPurpose(Lead, row, 'profiling', { purposes })).rejects.toThrow(PurposeError);
    await expect(readForPurpose(Lead, row, 'Not A Purpose')).rejects.toThrow(/invalid purpose/);
    expect(() => f.string().purpose()).toThrow(/at least one/);
    expect(() => f.string().purpose('Bad Name')).toThrow(/invalid purpose/);
    expect(() => definePurposes({ x: { description: ' ', legalBasis: 'contract' } })).toThrow(/description/);
  });

  it('a consent-based purpose releases the field only with consent, checked for the row owner', async () => {
    const asked: Array<[string, string | undefined]> = [];
    const consent = (p: string, subject: string | undefined) => { asked.push([p, subject]); return subject === 'u1'; };
    expect(await readForPurpose(Lead, row, 'marketing', { purposes, consent })).toMatchObject({ email: 'ada@example.com' });
    expect(await readForPurpose(Lead, { ...row, user_id: 'u2' }, 'marketing', { purposes, consent })).not.toHaveProperty('email');
    expect(asked).toEqual([['marketing', 'u1'], ['marketing', 'u2']]);
    await expect(readForPurpose(Lead, row, 'marketing', { purposes })).rejects.toThrow(/based on consent/);
  });

  it('a consent check that does not return true withholds (fails closed)', async () => {
    const out = await readForPurpose(Lead, row, 'marketing', { purposes, consent: (() => undefined) as never });
    expect(out).not.toHaveProperty('email');
  });

  it('reports every read for the audit log', async () => {
    const events: unknown[] = [];
    await readForPurpose(Lead, row, 'marketing', { purposes, consent: () => false, onRead: (e) => { events.push(e); } });
    expect(events).toEqual([{
      schema: 'leads', purpose: 'marketing', subject: 'u1', released: [],
      withheld: [{ field: 'email', reason: 'consent' }, { field: 'phone', reason: 'purpose' }],
    }]);
  });

  it('strict mode refuses personal data that has no purpose', async () => {
    expect(unboundPiiFields(Customers)).toEqual(['notes']);
    await expect(readForPurpose(Customers, {}, 'account', { strict: true })).rejects.toThrow(/without \.purpose\(\): notes/);
    await expect(readForPurpose(Lead, row, 'account', { strict: true })).resolves.toMatchObject({ email: 'ada@example.com' });
  });

  it('reads lists row by row and summarises the purposes', async () => {
    const out = await readAllForPurpose(Lead, [row, { ...row, id: '2' }], 'support', { purposes });
    expect(out.map((r) => Object.keys(r).sort())).toEqual([['id', 'name', 'phone', 'user_id'], ['id', 'name', 'phone', 'user_id']]);
    expect(purposeSummary([Lead])).toEqual([
      { table: 'leads', field: 'email', purposes: ['account', 'marketing'] },
      { table: 'leads', field: 'phone', purposes: ['support'] },
    ]);
  });
});

describe('crypto-shredding: erasing a person destroys their key', () => {
  const master = randomBytes(32);

  for (const kind of ['memory', 'sql'] as const) {
    describe(`${kind} key store`, () => {
      const make = async () => {
        if (kind === 'sql') await db.exec(subjectKeyTablesSql());
        const store = kind === 'sql' ? sqlSubjectKeyStore(db) : memorySubjectKeyStore();
        const shreds: unknown[] = [];
        return { store, shreds, keys: subjectKeys({ store, wrap: staticKeyWrapper(master), onShred: (e) => { shreds.push(e); } }) };
      };
      const restoreKey = async (store: unknown, wrapped: string) => {
        if (kind === 'sql') await db.execute(sql`INSERT INTO ${sql.identifier(SUBJECT_KEYS_TABLE)} ("subject_id", "wrapped_key", "created_at") VALUES (${'alice'}, ${wrapped}, ${'2026-01-01'})`);
        else (store as ReturnType<typeof memorySubjectKeyStore>).keys.set('alice', wrapped);
      };

      it('round-trips, and each person has their own key', async () => {
        const { keys } = await make();
        const a = await keys.encrypt('alice', 'profiles', 'notes', 'allergic to nuts');
        const b = await keys.encrypt('bob', 'profiles', 'notes', 'allergic to nuts');
        expect(isShredEncrypted(a)).toBe(true);
        expect(a).not.toContain('allergic');
        expect(a).not.toBe(b);
        expect(await keys.decrypt('alice', 'profiles', 'notes', a)).toBe('allergic to nuts');
        await expect(keys.decrypt('bob', 'profiles', 'notes', a)).rejects.toMatchObject({ code: 'decrypt' });
      });

      it('a value moved to another column or table does not decrypt', async () => {
        const { keys } = await make();
        const a = await keys.encrypt('alice', 'profiles', 'notes', 'x');
        await expect(keys.decrypt('alice', 'profiles', 'bio', a)).rejects.toMatchObject({ code: 'decrypt' });
        await expect(keys.decrypt('alice', 'orders', 'notes', a)).rejects.toMatchObject({ code: 'decrypt' });
      });

      it('after shred, old ciphertext (a backup copy) cannot be read, for that person only', async () => {
        const { keys, shreds } = await make();
        const backupCopyOfA = await keys.encrypt('alice', 'profiles', 'notes', 'secret a');
        const b = await keys.encrypt('bob', 'profiles', 'notes', 'secret b');
        expect(await keys.shred('alice')).toMatchObject({ hadKey: true });
        await expect(keys.decrypt('alice', 'profiles', 'notes', backupCopyOfA)).rejects.toMatchObject({ code: 'shredded' });
        expect(await keys.decryptOrNull('alice', 'profiles', 'notes', backupCopyOfA)).toBeNull();
        expect(await keys.decrypt('bob', 'profiles', 'notes', b)).toBe('secret b');
        expect(await keys.isShredded('alice')).toBe(true);
        expect(shreds).toEqual([expect.objectContaining({ subjectId: 'alice', hadKey: true })]);
        // Idempotent, and it never mints a new key for an erased id.
        expect(await keys.shred('alice')).toMatchObject({ hadKey: false });
        await expect(keys.encrypt('alice', 'profiles', 'notes', 'again')).rejects.toMatchObject({ code: 'shredded' });
      });

      it('a key restored from a backup is refused and removed again', async () => {
        const { keys, store } = await make();
        const a = await keys.encrypt('alice', 'profiles', 'notes', 'secret');
        const wrappedBackup = (await store.get('alice'))!;
        await keys.shred('alice');
        // Simulate restoring the key table from a backup taken before the erasure.
        await restoreKey(store, wrappedBackup);
        await expect(keys.decrypt('alice', 'profiles', 'notes', a)).rejects.toMatchObject({ code: 'shredded' });
        expect(await store.get('alice')).toBeNull();
        await restoreKey(store, wrappedBackup);
        expect(await keys.reapShredded()).toBe(1);
        expect(await store.get('alice')).toBeNull();
      });
    });
  }

  it('the tombstone table holds hashes, not the ids of erased people', async () => {
    await db.exec(subjectKeyTablesSql());
    const keys = subjectKeys({ store: sqlSubjectKeyStore(db), wrap: staticKeyWrapper(master) });
    await keys.encrypt('alice@example.com', 't', 'c', 'x');
    await keys.shred('alice@example.com');
    const rows = await db.query<{ subject_hash: string }>(sql`SELECT * FROM ${sql.identifier(SUBJECT_SHREDS_TABLE)}`);
    expect(rows).toHaveLength(1);
    expect(rows[0].subject_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain('alice');
  });

  it('the stored key is wrapped: the wrong master key cannot unwrap it', async () => {
    const store = memorySubjectKeyStore();
    const a = await subjectKeys({ store, wrap: staticKeyWrapper(master) }).encrypt('alice', 't', 'c', 'x');
    expect([...store.keys.values()][0]).toMatch(/^psk1\./);
    await expect(subjectKeys({ store, wrap: staticKeyWrapper(randomBytes(32)) }).decrypt('alice', 't', 'c', a)).rejects.toMatchObject({ code: 'decrypt' });
    expect(() => staticKeyWrapper(randomBytes(16))).toThrow(/32 bytes/);
  });

  it('works with a KMS wrapper', async () => {
    const kms = { name: 'fake', wrap: async (k: Uint8Array) => Uint8Array.from(k, (b) => b ^ 0x5a), unwrap: async (w: Uint8Array) => Uint8Array.from(w, (b) => b ^ 0x5a) };
    const keys = subjectKeys({ store: memorySubjectKeyStore(), wrap: kmsKeyWrapper(kms) });
    expect(await keys.decrypt('u', 't', 'c', await keys.encrypt('u', 't', 'c', 'hello'))).toBe('hello');
  });

  it('rejects unusable subject ids', async () => {
    const keys = subjectKeys({ store: memorySubjectKeyStore(), wrap: staticKeyWrapper(master) });
    for (const bad of ['', 'has space', 'x'.repeat(201), 'new\nline']) await expect(keys.encrypt(bad, 't', 'c', 'x')).rejects.toBeInstanceOf(SubjectKeyError);
  });
});

describe('Postgres row-level security from the schema', () => {
  const Orders = defineSchema('orders', { id: f.id(), total: f.int() }, { tenantColumn: 'tenant_id' });
  const Global = defineSchema('countries', { id: f.id() });

  it('generates a forced, restrictive policy that fails closed when no tenant is set', () => {
    expect(rlsStatements(Orders)).toEqual([
      'ALTER TABLE "orders" ENABLE ROW LEVEL SECURITY',
      'ALTER TABLE "orders" FORCE ROW LEVEL SECURITY',
      `DROP POLICY IF EXISTS "${RLS_POLICY_NAME}" ON "orders"`,
      `CREATE POLICY "${RLS_POLICY_NAME}" ON "orders" AS RESTRICTIVE FOR ALL USING ("tenant_id" = NULLIF(current_setting('${RLS_TENANT_SETTING}', true), '')) WITH CHECK ("tenant_id" = NULLIF(current_setting('${RLS_TENANT_SETTING}', true), ''))`,
      `DROP POLICY IF EXISTS "${RLS_POLICY_NAME}_allow" ON "orders"`,
      `CREATE POLICY "${RLS_POLICY_NAME}_allow" ON "orders" AS PERMISSIVE FOR ALL USING (true) WITH CHECK (true)`,
    ]);
    expect(() => rlsStatements(Global)).toThrow(/no tenantColumn/);
    expect(rlsSql(Orders, Global).split('\n')).toHaveLength(6);
    expect(dropRlsStatements(Orders).at(-1)).toBe('ALTER TABLE "orders" DISABLE ROW LEVEL SECURITY');
  });

  const fakePg = (answers: Record<string, unknown[]> = {}) => {
    const log: Array<{ text: string; values?: unknown[] }> = [];
    const pg = postgresAdapter({
      async query(text: string, values?: unknown[]) {
        log.push({ text, ...(values?.length ? { values } : {}) });
        const hit = Object.keys(answers).find((k) => text.includes(k));
        return { rows: hit ? answers[hit] : [], rowCount: 0 };
      },
    });
    return { db: pg, log };
  };

  it('withTenant sets the tenant for the transaction only, as a bind parameter, before any query', async () => {
    const { db: pg, log } = fakePg({ COUNT: [{ n: 0 }] });
    await withTenant(pg, tenantScope('tenant-1'), (tx) => createRepository(tx, Orders).list(tenantScope('tenant-1')));
    expect(log[0].text).toBe('BEGIN');
    expect(log[1]).toEqual({ text: 'SELECT set_config($1, $2, true)', values: [RLS_TENANT_SETTING, 'tenant-1'] });
    expect(log.at(-1)!.text).toBe('COMMIT');
    expect(log.slice(2, -1).every((q) => q.text.includes('"orders"'))).toBe(true);
  });

  it('withTenant rolls back on error and refuses a missing scope or another database', async () => {
    const { db: pg, log } = fakePg();
    await expect(withTenant(pg, tenantScope('t1'), async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(log.at(-1)!.text).toBe('ROLLBACK');
    await expect(withTenant(pg, GLOBAL_SCOPE as never, async () => 1)).rejects.toBeInstanceOf(TenantScopeError);
    await expect(withTenant(db, tenantScope('t1'), async () => 1)).rejects.toThrow(/needs Postgres/);
  });

  it('rlsDoctor reports a role or table that bypasses the policy', async () => {
    const role = (o: object) => [{ rolname: 'app', rolsuper: false, rolbypassrls: false, ...o }];
    const superuser = fakePg({ pg_roles: role({ rolname: 'postgres', rolsuper: true }), pg_class: [{ relrowsecurity: true, relforcerowsecurity: true }], pg_policies: [{ x: 1 }] });
    expect(await rlsDoctor(superuser.db, [Orders])).toEqual([{ level: 'error', message: expect.stringContaining('superuser "postgres"') }]);

    const bypass = fakePg({ pg_roles: role({ rolbypassrls: true }), pg_class: [{ relrowsecurity: true, relforcerowsecurity: true }], pg_policies: [{ x: 1 }] });
    expect((await rlsDoctor(bypass.db, [Orders]))[0].message).toMatch(/BYPASSRLS/);

    const off = fakePg({ pg_roles: role({}), pg_class: [{ relrowsecurity: false, relforcerowsecurity: false }] });
    expect(await rlsDoctor(off.db, [Orders, Global])).toEqual([{ level: 'error', table: 'orders', message: expect.stringContaining('not enabled') }]);

    const unforced = fakePg({ pg_roles: role({}), pg_class: [{ relrowsecurity: true, relforcerowsecurity: false }] });
    expect((await rlsDoctor(unforced.db, [Orders])).map((x) => x.message)).toEqual([expect.stringContaining('FORCE'), expect.stringContaining('is missing')]);

    const good = fakePg({ pg_roles: role({}), pg_class: [{ relrowsecurity: true, relforcerowsecurity: true }], pg_policies: [{ x: 1 }] });
    expect(await rlsDoctor(good.db, [Orders])).toEqual([]);
    expect(await rlsDoctor(db, [Orders])).toEqual([{ level: 'warning', message: expect.stringContaining('sqlite') }]);
  });
});
