/**
 * Field-level encryption (ROADMAP-2 goal 150) and KMS envelope keys
 * (goal 149).
 *
 * A stored value is `pfe1.<keyId>.<iv>.<tag>.<ciphertext>` (base64url):
 * AES-256-GCM with the key id kept next to the data, and the table and
 * column bound in as associated data so a ciphertext copied into another
 * column or table does not decrypt. Rotating keys is adding a new current
 * key: old rows keep decrypting with the key their id names.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const FIELD_CIPHER_PREFIX = 'pfe1';

/** Supplies data keys by id. */
export interface FieldKeyring {
  /** Id of the key new values are encrypted with. */
  currentKeyId(): string | Promise<string>;
  /** 32-byte key for `id`; throws for an unknown id. */
  key(id: string): Uint8Array | Promise<Uint8Array>;
}

export class FieldDecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FieldDecryptionError';
  }
}

const KEY_ID_RE = /^[A-Za-z0-9_:-]{1,64}$/;

/** A keyring from static keys (`{ id: base64 or 32 bytes }`), e.g. loaded from a `Secret`. */
export function staticFieldKeyring(keys: Record<string, string | Uint8Array>, current: string): FieldKeyring {
  const map = new Map<string, Uint8Array>();
  for (const [id, k] of Object.entries(keys)) {
    if (!KEY_ID_RE.test(id)) throw new Error(`invalid key id ${JSON.stringify(id)}`);
    const bytes = typeof k === 'string' ? Buffer.from(k, 'base64') : k;
    if (bytes.length !== 32) throw new Error(`field key ${id} must be 32 bytes`);
    map.set(id, bytes);
  }
  if (!map.has(current)) throw new Error(`current key ${current} is not in the keyring`);
  return {
    currentKeyId: () => current,
    key(id) {
      const k = map.get(id);
      if (!k) throw new FieldDecryptionError(`unknown field key id ${id}`);
      return k;
    },
  };
}

function aad(table: string, column: string): Buffer {
  return Buffer.from(`pledge-field|${table}|${column}`);
}

export function isEncryptedValue(v: unknown): v is string {
  return typeof v === 'string' && v.startsWith(`${FIELD_CIPHER_PREFIX}.`);
}

export async function encryptField(keyring: FieldKeyring, table: string, column: string, plaintext: string): Promise<string> {
  const id = await keyring.currentKeyId();
  if (!KEY_ID_RE.test(id)) throw new Error(`invalid key id ${JSON.stringify(id)}`);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', await keyring.key(id), iv);
  cipher.setAAD(aad(table, column));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [FIELD_CIPHER_PREFIX, id, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

export async function decryptField(keyring: FieldKeyring, table: string, column: string, stored: string): Promise<string> {
  const parts = stored.split('.');
  if (parts.length !== 5 || parts[0] !== FIELD_CIPHER_PREFIX || !KEY_ID_RE.test(parts[1])) {
    throw new FieldDecryptionError(`${table}.${column}: value is not field-encrypted`);
  }
  const [, id, ivB64, tagB64, ct] = parts;
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  // GCM accepts truncated tags (down to 4 bytes) unless told otherwise, which
  // makes forgery far cheaper; insist on exactly what encryptField writes.
  if (iv.length !== 12 || tag.length !== 16) {
    throw new FieldDecryptionError(`${table}.${column}: malformed value (bad IV or tag length)`);
  }
  try {
    const d = createDecipheriv('aes-256-gcm', await keyring.key(id), iv, { authTagLength: 16 });
    d.setAAD(aad(table, column));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  } catch (e) {
    if (e instanceof FieldDecryptionError) throw e;
    throw new FieldDecryptionError(`${table}.${column}: decryption failed (wrong key or tampered value)`);
  }
}

/** The key id a stored value names (for re-encryption jobs). */
export function fieldKeyId(stored: string): string | null {
  return isEncryptedValue(stored) ? stored.split('.')[1] ?? null : null;
}

// ── KMS envelope keys (goal 149) ────────────────────────────────────────────

/**
 * A key-management service that wraps (encrypts) and unwraps data keys
 * with a master key that never leaves it. Adapters for AWS KMS, GCP KMS
 * and Azure Key Vault are in ./kms.ts.
 */
export interface KmsClient {
  readonly name: string;
  wrap(dataKey: Uint8Array): Promise<Uint8Array>;
  unwrap(wrapped: Uint8Array): Promise<Uint8Array>;
}

/** Persists wrapped data keys by id (a DB table in production). */
export interface WrappedKeyStore {
  get(id: string): Promise<string | null> | string | null;
  put(id: string, wrappedB64: string): Promise<void> | void;
}

export function memoryWrappedKeyStore(): WrappedKeyStore & { readonly entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return { entries, get: (id) => entries.get(id) ?? null, put: (id, w) => void entries.set(id, w) };
}

/**
 * Envelope-encryption keyring: a fresh data key is generated, wrapped by the
 * KMS and stored (wrapped) under `kms-<hash>`; plaintext data keys live only
 * in memory. Rows name the data key id, so any instance can unwrap it.
 */
export function kmsFieldKeyring(kms: KmsClient, store: WrappedKeyStore): FieldKeyring & { rotate(): Promise<string> } {
  const cache = new Map<string, Uint8Array>();
  let current: Promise<string> | null = null;
  // A failed KMS call must not be cached: the next call retries.
  const start = (): Promise<string> => {
    const p = create();
    current = p;
    p.catch(() => {
      if (current === p) current = null;
    });
    return p;
  };
  const create = async (): Promise<string> => {
    const dek = randomBytes(32);
    const wrapped = Buffer.from(await kms.wrap(dek)).toString('base64');
    const id = `kms-${createHash('sha256').update(wrapped).digest('hex').slice(0, 24)}`;
    await store.put(id, wrapped);
    cache.set(id, dek);
    return id;
  };
  return {
    currentKeyId: () => current ?? start(),
    async key(id) {
      const hit = cache.get(id);
      if (hit) return hit;
      const wrapped = await store.get(id);
      if (!wrapped) throw new FieldDecryptionError(`unknown field key id ${id}`);
      const dek = await kms.unwrap(Buffer.from(wrapped, 'base64'));
      if (dek.length !== 32) throw new FieldDecryptionError(`KMS returned a ${dek.length}-byte key for ${id}`);
      cache.set(id, dek);
      return dek;
    },
    async rotate() {
      return start();
    },
  };
}
