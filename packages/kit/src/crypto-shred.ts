/**
 * Crypto-shredding: one data key per person, so erasing someone means
 * destroying their key.
 *
 * Deleting rows does not reach backups, replicas or log shipping. If a
 * person's values are encrypted with a key only that person has, then
 * deleting the key makes every copy of the ciphertext unreadable, wherever
 * it is. That is what `shred(subjectId)` does.
 *
 *   const keys = subjectKeys({ store: sqlSubjectKeyStore(db), wrap: staticKeyWrapper(masterKey) });
 *   const stored = await keys.encrypt(userId, 'profiles', 'notes', text);
 *   const text   = await keys.decrypt(userId, 'profiles', 'notes', stored);
 *   await keys.shred(userId);          // every value of that user is now unreadable
 *
 * A stored value is `pcs1.<iv>.<tag>.<ciphertext>` (base64url, AES-256-GCM).
 * The subject id, table and column are bound in as associated data, so a
 * ciphertext copied to another person, table or column does not decrypt.
 *
 * What it does not do: the key table itself must not be kept in long-lived
 * backups, or a restored backup brings the keys back. Back the key table up
 * separately with a short retention, or wrap the keys with a KMS
 * (`kmsKeyWrapper(kms)`). `shred` records a tombstone so a key restored from
 * a backup is refused and removed again (`reapShredded`).
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { sql, type Database } from './db';
import type { KmsClient } from './field-encryption';

export const SHRED_CIPHER_PREFIX = 'pcs1';

export class SubjectKeyError extends Error {
  readonly code: 'shredded' | 'invalid' | 'decrypt';
  constructor(code: SubjectKeyError['code'], message: string) {
    super(message);
    this.name = 'SubjectKeyError';
    this.code = code;
  }
}

/** Wraps (encrypts) a subject's data key with a master key. */
export interface KeyWrapper {
  wrap(plaintextKey: Uint8Array): Promise<string> | string;
  unwrap(wrapped: string): Promise<Uint8Array> | Uint8Array;
}

/** Where wrapped subject keys and shred tombstones live. */
export interface SubjectKeyStore {
  get(subjectId: string): Promise<string | null>;
  /** Stores the key only if the subject has none; returns the key that is stored afterwards. */
  putIfAbsent(subjectId: string, wrapped: string): Promise<string>;
  /** Deletes the key and records the tombstone, atomically. */
  shred(subjectId: string, at: Date): Promise<boolean>;
  isShredded(subjectId: string): Promise<boolean>;
  /** Deletes any key whose subject has a tombstone (after a backup restore). Returns how many. */
  reapShredded(): Promise<number>;
}

const SUBJECT_RE = /^[\x21-\x7e]{1,200}$/;

function assertSubject(id: string): void {
  if (typeof id !== 'string' || !SUBJECT_RE.test(id)) throw new SubjectKeyError('invalid', 'subject id must be 1–200 printable ASCII characters without spaces');
}

/** The tombstone stores a hash, so the list of erased people is not itself a list of ids. */
function tombstoneId(subjectId: string): string {
  return createHash('sha256').update(`pledge-shred|${subjectId}`).digest('hex');
}

/** In-memory store for tests and single-process tools. */
export function memorySubjectKeyStore(): SubjectKeyStore & { readonly keys: Map<string, string>; readonly tombstones: Map<string, string> } {
  const keys = new Map<string, string>();
  const tombstones = new Map<string, string>();
  return {
    keys, tombstones,
    async get(id) { return keys.get(id) ?? null; },
    async putIfAbsent(id, wrapped) {
      if (!keys.has(id)) keys.set(id, wrapped);
      return keys.get(id)!;
    },
    async shred(id, at) {
      const had = keys.delete(id);
      tombstones.set(tombstoneId(id), at.toISOString());
      return had;
    },
    async isShredded(id) { return tombstones.has(tombstoneId(id)); },
    async reapShredded() {
      let n = 0;
      for (const id of [...keys.keys()]) if (tombstones.has(tombstoneId(id))) { keys.delete(id); n++; }
      return n;
    },
  };
}

export const SUBJECT_KEYS_TABLE = 'pledge_subject_keys';
export const SUBJECT_SHREDS_TABLE = 'pledge_subject_shreds';

/** DDL for the SQL key store. Run it from a migration. */
export function subjectKeyTablesSql(): string {
  return [
    `CREATE TABLE IF NOT EXISTS "${SUBJECT_KEYS_TABLE}" ("subject_id" TEXT PRIMARY KEY, "wrapped_key" TEXT NOT NULL, "created_at" TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS "${SUBJECT_SHREDS_TABLE}" ("subject_hash" TEXT PRIMARY KEY, "shredded_at" TEXT NOT NULL)`,
  ].join(';\n');
}

/** Key store on the app database (Postgres or SQLite). */
export function sqlSubjectKeyStore(db: Database, options: { now?: () => Date } = {}): SubjectKeyStore {
  const keys = sql.identifier(SUBJECT_KEYS_TABLE);
  const shreds = sql.identifier(SUBJECT_SHREDS_TABLE);
  const now = options.now ?? (() => new Date());
  const read = async (q: Database, id: string): Promise<string | null> => {
    const rows = await q.query<{ wrapped_key: string }>(sql`SELECT "wrapped_key" FROM ${keys} WHERE "subject_id" = ${id}`);
    return rows[0]?.wrapped_key ?? null;
  };
  return {
    get: (id) => read(db, id),
    putIfAbsent(id, wrapped) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`INSERT INTO ${keys} ("subject_id", "wrapped_key", "created_at") VALUES (${id}, ${wrapped}, ${now().toISOString()}) ON CONFLICT ("subject_id") DO NOTHING`);
        return (await read(tx, id))!;
      });
    },
    shred(id, at) {
      return db.transaction(async (tx) => {
        const { rowsAffected } = await tx.execute(sql`DELETE FROM ${keys} WHERE "subject_id" = ${id}`);
        await tx.execute(sql`INSERT INTO ${shreds} ("subject_hash", "shredded_at") VALUES (${tombstoneId(id)}, ${at.toISOString()}) ON CONFLICT ("subject_hash") DO NOTHING`);
        return rowsAffected > 0;
      });
    },
    async isShredded(id) {
      const rows = await db.query(sql`SELECT 1 AS "x" FROM ${shreds} WHERE "subject_hash" = ${tombstoneId(id)}`);
      return rows.length > 0;
    },
    async reapShredded() {
      // Tombstones hold hashes, so match in the app: the key table is small (one row per person).
      const all = await db.query<{ subject_id: string }>(sql`SELECT "subject_id" FROM ${keys}`);
      let n = 0;
      for (const { subject_id } of all) {
        const dead = await db.query(sql`SELECT 1 AS "x" FROM ${shreds} WHERE "subject_hash" = ${tombstoneId(subject_id)}`);
        if (dead.length) { n += (await db.execute(sql`DELETE FROM ${keys} WHERE "subject_id" = ${subject_id}`)).rowsAffected; }
      }
      return n;
    },
  };
}

/** Wraps subject keys with a local 32-byte master key (AES-256-GCM). For production, prefer a KMS. */
export function staticKeyWrapper(masterKey: Uint8Array | string): KeyWrapper {
  const key = typeof masterKey === 'string' ? Buffer.from(masterKey, 'base64') : Buffer.from(masterKey);
  if (key.length !== 32) throw new Error('staticKeyWrapper: the master key must be 32 bytes');
  const aad = Buffer.from('pledge-subject-key');
  return {
    wrap(plain) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      c.setAAD(aad);
      const ct = Buffer.concat([c.update(plain), c.final()]);
      return ['psk1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
    },
    unwrap(wrapped) {
      const [p, iv, tag, ct] = wrapped.split('.');
      if (p !== 'psk1' || !iv || !tag || !ct) throw new SubjectKeyError('decrypt', 'subject key: not a wrapped key');
      try {
        const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
        d.setAAD(aad);
        d.setAuthTag(Buffer.from(tag, 'base64url'));
        return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]);
      } catch {
        throw new SubjectKeyError('decrypt', 'subject key: unwrap failed (wrong master key or tampered value)');
      }
    },
  };
}

/** Wraps subject keys with a KMS master key (AWS KMS, GCP KMS, Azure Key Vault adapters in ./kms.ts). */
export function kmsKeyWrapper(kms: KmsClient): KeyWrapper {
  return {
    wrap: async (plain) => `pkk1.${Buffer.from(await kms.wrap(plain)).toString('base64url')}`,
    async unwrap(wrapped) {
      if (!wrapped.startsWith('pkk1.')) throw new SubjectKeyError('decrypt', 'subject key: not a KMS-wrapped key');
      return kms.unwrap(Buffer.from(wrapped.slice(5), 'base64url'));
    },
  };
}

export interface SubjectKeysOptions {
  store: SubjectKeyStore;
  /** `staticKeyWrapper(masterKey)` or `kmsKeyWrapper(kms)`. */
  wrap: KeyWrapper;
  now?: () => Date;
  /** Called after a shred, e.g. to write the audit log. Receives no key material. */
  onShred?: (event: { subjectId: string; at: string; hadKey: boolean }) => void | Promise<void>;
}

export interface SubjectKeys {
  encrypt(subjectId: string, table: string, column: string, plaintext: string): Promise<string>;
  /** Throws `SubjectKeyError('shredded')` once the subject's key is gone. */
  decrypt(subjectId: string, table: string, column: string, stored: string): Promise<string>;
  /** `decrypt`, but returns `null` for a shredded subject (for list views). */
  decryptOrNull(subjectId: string, table: string, column: string, stored: string): Promise<string | null>;
  /** Destroys the subject's key. Every value encrypted for them becomes unreadable. Idempotent. */
  shred(subjectId: string): Promise<{ hadKey: boolean; at: string }>;
  isShredded(subjectId: string): Promise<boolean>;
  /** Run after restoring a backup: removes keys that were shredded before. */
  reapShredded(): Promise<number>;
}

export function isShredEncrypted(v: unknown): v is string {
  return typeof v === 'string' && v.startsWith(`${SHRED_CIPHER_PREFIX}.`);
}

function aad(subjectId: string, table: string, column: string): Buffer {
  return Buffer.from(`pledge-shred|${subjectId}|${table}|${column}`);
}

export function subjectKeys(options: SubjectKeysOptions): SubjectKeys {
  const { store } = options;
  const now = options.now ?? (() => new Date());
  const wrap = (k: Uint8Array) => options.wrap.wrap(k);
  const unwrap = (w: string) => options.wrap.unwrap(w);

  const existingKey = async (subjectId: string): Promise<Uint8Array | null> => {
    const wrapped = await store.get(subjectId);
    if (wrapped === null) return null;
    // A key that came back with a restored backup is not usable.
    if (await store.isShredded(subjectId)) {
      await store.shred(subjectId, now());
      return null;
    }
    const key = await unwrap(wrapped);
    if (key.length !== 32) throw new SubjectKeyError('decrypt', 'subject key: unwrapped key is not 32 bytes');
    return key;
  };

  const keys: SubjectKeys = {
    async encrypt(subjectId, table, column, plaintext) {
      assertSubject(subjectId);
      if (await store.isShredded(subjectId)) {
        throw new SubjectKeyError('shredded', `subject ${JSON.stringify(subjectId)} was erased: no new data can be stored for them under the same id`);
      }
      let key = await existingKey(subjectId);
      if (!key) {
        const fresh = randomBytes(32);
        // Another request may have created the key first: use whichever is stored.
        const stored = await store.putIfAbsent(subjectId, await wrap(fresh));
        key = Buffer.from(await unwrap(stored));
      }
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      c.setAAD(aad(subjectId, table, column));
      const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
      return [SHRED_CIPHER_PREFIX, iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
    },
    async decrypt(subjectId, table, column, stored) {
      assertSubject(subjectId);
      const parts = stored.split('.');
      if (parts.length !== 4 || parts[0] !== SHRED_CIPHER_PREFIX) throw new SubjectKeyError('decrypt', `${table}.${column}: value is not subject-encrypted`);
      const key = await existingKey(subjectId);
      if (!key) throw new SubjectKeyError('shredded', `${table}.${column}: the key of subject ${JSON.stringify(subjectId)} was destroyed`);
      try {
        const d = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64url'));
        d.setAAD(aad(subjectId, table, column));
        d.setAuthTag(Buffer.from(parts[2], 'base64url'));
        return Buffer.concat([d.update(Buffer.from(parts[3], 'base64url')), d.final()]).toString('utf8');
      } catch {
        throw new SubjectKeyError('decrypt', `${table}.${column}: decryption failed (wrong subject, or tampered value)`);
      }
    },
    async decryptOrNull(subjectId, table, column, stored) {
      try {
        return await keys.decrypt(subjectId, table, column, stored);
      } catch (e) {
        if (e instanceof SubjectKeyError && e.code === 'shredded') return null;
        throw e;
      }
    },
    async shred(subjectId) {
      assertSubject(subjectId);
      const at = now();
      const hadKey = await store.shred(subjectId, at);
      const event = { subjectId, at: at.toISOString(), hadKey };
      await options.onShred?.(event);
      return { hadKey, at: event.at };
    },
    isShredded: (subjectId) => store.isShredded(subjectId),
    reapShredded: () => store.reapShredded(),
  };
  return keys;
}
