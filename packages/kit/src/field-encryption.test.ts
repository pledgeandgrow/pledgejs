import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { openSqlite, sql } from './db';
import { defineSchema, f } from './schema';
import { createRepository, tenantScope } from './tenancy';
import { schemaDataCollector } from './gdpr';
import { decryptField, encryptField, fieldKeyId, FieldDecryptionError, staticFieldKeyring } from './field-encryption';

/** ROADMAP-2 goal 150 — field-level encryption for marked PII columns. */
const Patient = defineSchema('patients', {
  id: f.id(),
  name: f.string(),
  ssn: f.string().encrypted(),
  notes: f.text().optional().encrypted(),
  owner_id: f.string(),
}, { tenantColumn: 'tenant_id', ownerColumn: 'owner_id' });

const k1 = randomBytes(32);
const k2 = randomBytes(32);
const clinic = tenantScope('clinic');

describe('field-level encryption', () => {
  it('rows are encrypted at rest with the key id next to the data, and decrypt through the repository', async () => {
    const db = await openSqlite(':memory:');
    await db.exec(Patient.createTableSql('sqlite'));
    const repo = createRepository(db, Patient, { keyring: staticFieldKeyring({ k1 }, 'k1') });
    const created = await repo.create(clinic, { name: 'Ada', ssn: '123-45-6789', notes: 'allergic to penicillin', owner_id: 'u1' });
    expect(created.ssn).toBe('123-45-6789');

    const [raw] = await db.query<Record<string, string>>(sql`SELECT * FROM patients WHERE tenant_id = ${clinic.tenantId}`);
    expect(raw.name).toBe('Ada');
    expect(raw.ssn).toMatch(/^pfe1\.k1\./);
    expect(fieldKeyId(raw.ssn)).toBe('k1');
    expect(JSON.stringify(raw)).not.toMatch(/123-45-6789|penicillin/);

    expect((await repo.get(clinic, created.id))?.ssn).toBe('123-45-6789');
    expect((await repo.list(clinic)).rows[0].notes).toBe('allergic to penicillin');
    await repo.update(clinic, created.id, { notes: 'none' });
    expect((await repo.get(clinic, created.id))?.notes).toBe('none');

    // Encrypted columns cannot be filtered, searched or sorted on.
    await expect(repo.list(clinic, { filters: { ssn: 'x' } })).rejects.toThrow(/encrypted/);
    await expect(repo.list(clinic, { q: 'x', searchFields: ['ssn'] })).rejects.toThrow(/encrypted/);

    // GDPR export decrypts for the data subject.
    const exported = await schemaDataCollector(db, Patient, { keyring: staticFieldKeyring({ k1 }, 'k1') }).export('u1');
    expect(exported[0].data.ssn).toBe('123-45-6789');
  });

  it('decrypts only with the key: no keyring, the wrong key, or another column all fail', async () => {
    const db = await openSqlite(':memory:');
    await db.exec(Patient.createTableSql('sqlite'));
    expect(() => createRepository(db, Patient)).toThrow(/keyring/);
    const repo = createRepository(db, Patient, { keyring: staticFieldKeyring({ k1 }, 'k1') });
    const p = await repo.create(clinic, { name: 'Bob', ssn: '987', owner_id: 'u2' });

    const wrongKey = createRepository(db, Patient, { keyring: staticFieldKeyring({ k1: k2 }, 'k1') });
    await expect(wrongKey.get(clinic, p.id)).rejects.toBeInstanceOf(FieldDecryptionError);
    const unknownId = createRepository(db, Patient, { keyring: staticFieldKeyring({ k2 }, 'k2') });
    await expect(unknownId.get(clinic, p.id)).rejects.toThrow(/unknown field key id k1/);

    const ring = staticFieldKeyring({ k1 }, 'k1');
    const ct = await encryptField(ring, 'patients', 'ssn', 'secret');
    await expect(decryptField(ring, 'patients', 'notes', ct)).rejects.toThrow(/decryption failed/);
    await expect(decryptField(ring, 'users', 'ssn', ct)).rejects.toThrow(/decryption failed/);
    const tampered = ct.slice(0, -2) + (ct.endsWith('AA') ? 'BB' : 'AA');
    await expect(decryptField(ring, 'patients', 'ssn', tampered)).rejects.toThrow();
  });

  it('key rotation: new rows use the new key, old rows keep decrypting', async () => {
    const db = await openSqlite(':memory:');
    await db.exec(Patient.createTableSql('sqlite'));
    const old = await createRepository(db, Patient, { keyring: staticFieldKeyring({ k1 }, 'k1') }).create(clinic, { name: 'A', ssn: 'one', owner_id: 'u' });
    const repo = createRepository(db, Patient, { keyring: staticFieldKeyring({ k1, k2 }, 'k2') });
    const fresh = await repo.create(clinic, { name: 'B', ssn: 'two', owner_id: 'u' });
    const raws = await db.query<{ id: string; ssn: string }>(sql`SELECT id, ssn FROM patients WHERE tenant_id = ${clinic.tenantId}`);
    expect(fieldKeyId(raws.find((r) => r.id === fresh.id)!.ssn)).toBe('k2');
    expect((await repo.get(clinic, old.id))?.ssn).toBe('one');
  });

  it('only text kinds can be encrypted', () => {
    expect(() => f.int().encrypted()).toThrow(/text fields/);
    expect(f.email().encrypted().config.pii).toBe(true);
  });

  it('rejects truncated GCM tags and odd IV lengths (PJK-4)', async () => {
    const ring = staticFieldKeyring({ k1 }, 'k1');
    const stored = await encryptField(ring, 'patients', 'ssn', 'secret');
    const [p, id, iv, tag, ct] = stored.split('.');
    const shortTag = Buffer.from(tag!, 'base64url').subarray(0, 4).toString('base64url');
    await expect(decryptField(ring, 'patients', 'ssn', [p, id, iv, shortTag, ct].join('.'))).rejects.toBeInstanceOf(FieldDecryptionError);
    const longIv = Buffer.concat([Buffer.from(iv!, 'base64url'), Buffer.alloc(4)]).toString('base64url');
    await expect(decryptField(ring, 'patients', 'ssn', [p, id, longIv, tag, ct].join('.'))).rejects.toBeInstanceOf(FieldDecryptionError);
    expect(await decryptField(ring, 'patients', 'ssn', stored)).toBe('secret');
  });
});
