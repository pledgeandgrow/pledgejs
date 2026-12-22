import { describe, expect, it } from 'vitest';
import { createCipheriv, createDecipheriv, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, constants } from 'node:crypto';
import { awsKms, azureKeyVault, gcpKms } from './kms';
import { decryptField, encryptField, kmsFieldKeyring, memoryWrappedKeyStore, type KmsClient } from './field-encryption';

/**
 * ROADMAP-2 goal 149 — contract tests for the KMS adapters, each against a
 * local mock that follows its SDK's request/response shape and keeps the
 * master key inside the "service".
 */

/** AES-GCM sealing the mocks use as their master key. */
function sealer(master = randomBytes(32)) {
  return {
    seal(pt: Uint8Array, aad: string) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', master, iv);
      c.setAAD(Buffer.from(aad));
      const ct = Buffer.concat([c.update(pt), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), ct]);
    },
    open(blob: Uint8Array, aad: string) {
      const b = Buffer.from(blob);
      const d = createDecipheriv('aes-256-gcm', master, b.subarray(0, 12));
      d.setAAD(Buffer.from(aad));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]);
    },
  };
}

class EncryptCommand { constructor(readonly input: Record<string, unknown>) {} }
class DecryptCommand { constructor(readonly input: Record<string, unknown>) {} }

function mockAws(keyId: string) {
  const s = sealer();
  const calls: string[] = [];
  return {
    calls,
    client: {
      async send(cmd: unknown) {
        const input = (cmd as { input: Record<string, unknown> }).input;
        const ctx = JSON.stringify(input.EncryptionContext);
        if (input.KeyId !== keyId) throw new Error('NotFoundException');
        if (cmd instanceof EncryptCommand) { calls.push('Encrypt'); return { CiphertextBlob: s.seal(input.Plaintext as Uint8Array, ctx) }; }
        if (cmd instanceof DecryptCommand) { calls.push('Decrypt'); return { Plaintext: s.open(input.CiphertextBlob as Uint8Array, ctx) }; }
        throw new Error('unknown command');
      },
    },
  };
}

function mockGcp(keyName: string) {
  const s = sealer();
  const aad = (r: { name: string; additionalAuthenticatedData?: Uint8Array }) => {
    if (r.name !== keyName) throw new Error('5 NOT_FOUND');
    return Buffer.from(r.additionalAuthenticatedData ?? []).toString();
  };
  return {
    async encrypt(r: { name: string; plaintext: Uint8Array; additionalAuthenticatedData?: Uint8Array }) { return [{ ciphertext: s.seal(r.plaintext, aad(r)) }] as [{ ciphertext: Uint8Array }]; },
    async decrypt(r: { name: string; ciphertext: Uint8Array; additionalAuthenticatedData?: Uint8Array }) { return [{ plaintext: s.open(r.ciphertext, aad(r)) }] as [{ plaintext: Uint8Array }]; },
  };
}

function mockAzure() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const opts = (k: typeof publicKey | typeof privateKey) => ({ key: k, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' });
  return {
    async wrapKey(alg: string, key: Uint8Array) { if (alg !== 'RSA-OAEP-256') throw new Error('bad alg'); return { result: publicEncrypt(opts(publicKey), key) }; },
    async unwrapKey(alg: string, k: Uint8Array) { if (alg !== 'RSA-OAEP-256') throw new Error('bad alg'); return { result: privateDecrypt(opts(privateKey), k) }; },
  };
}

const adapters: Array<[string, () => { kms: KmsClient; other: KmsClient }]> = [
  ['AWS KMS', () => {
    const m = mockAws('alias/app');
    return { kms: awsKms({ client: m.client, keyId: 'alias/app', EncryptCommand, DecryptCommand }), other: awsKms({ client: mockAws('alias/app').client, keyId: 'alias/app', EncryptCommand, DecryptCommand }) };
  }],
  ['GCP KMS', () => ({ kms: gcpKms({ client: mockGcp('projects/p/locations/l/keyRings/r/cryptoKeys/app'), keyName: 'projects/p/locations/l/keyRings/r/cryptoKeys/app' }), other: gcpKms({ client: mockGcp('k'), keyName: 'k' }) })],
  ['Azure Key Vault', () => ({ kms: azureKeyVault({ client: mockAzure() }), other: azureKeyVault({ client: mockAzure() }) })],
];

describe.each(adapters)('%s adapter contract', (_name, make) => {
  it('wraps and unwraps a data key; the wrapped form is not the key', async () => {
    const { kms } = make();
    const dek = randomBytes(32);
    const wrapped = await kms.wrap(dek);
    expect(Buffer.from(wrapped).includes(dek)).toBe(false);
    expect(Buffer.from(await kms.unwrap(wrapped))).toEqual(dek);
  });

  it('a key wrapped by another master key does not unwrap', async () => {
    const { kms, other } = make();
    await expect(kms.unwrap(await other.wrap(randomBytes(32)))).rejects.toThrow();
  });

  it('envelope keyring: two instances share wrapped keys and never store a plaintext key', async () => {
    const { kms } = make();
    const store = memoryWrappedKeyStore();
    const a = kmsFieldKeyring(kms, store);
    const ct = await encryptField(a, 'users', 'email', 'ada@example.com');
    expect(ct).toMatch(/^pfe1\.kms-[0-9a-f]{24}\./);
    const b = kmsFieldKeyring(kms, store);
    expect(await decryptField(b, 'users', 'email', ct)).toBe('ada@example.com');
    for (const wrapped of store.entries.values()) expect(Buffer.from(wrapped, 'base64').length).toBeGreaterThan(32);
    const rotated = await a.rotate();
    expect(rotated).not.toBe(ct.split('.')[1]);
    expect(await decryptField(a, 'users', 'email', ct)).toBe('ada@example.com');
  });

  it('envelope keyring: a failed KMS wrap is retried, not cached (PJK-11)', async () => {
    const { kms } = make();
    let fail = true;
    const flaky: KmsClient = {
      name: 'flaky',
      wrap: (k) => (fail ? Promise.reject(new Error('KMS unavailable')) : kms.wrap(k)),
      unwrap: (w) => kms.unwrap(w),
    };
    const ring = kmsFieldKeyring(flaky, memoryWrappedKeyStore());
    await expect(ring.currentKeyId()).rejects.toThrow(/KMS unavailable/);
    fail = false;
    expect(await ring.currentKeyId()).toMatch(/^kms-[0-9a-f]{24}$/);
  });
});
