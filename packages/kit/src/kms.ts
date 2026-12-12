/**
 * KMS adapters (ROADMAP-2 goal 149): AWS KMS, Google Cloud KMS and Azure Key
 * Vault wrap/unwrap data keys for `kmsFieldKeyring`, so the master key never
 * sits in an env var. No SDK is a dependency: pass the client you already
 * use. Each adapter only calls the documented SDK methods below.
 */

import type { KmsClient } from './field-encryption';

const CONTEXT = { purpose: 'pledgestack-field-dek' } as const;

// ── AWS KMS (@aws-sdk/client-kms v3) ────────────────────────────────────────

export interface AwsKmsLike {
  send(command: unknown): Promise<{ CiphertextBlob?: Uint8Array; Plaintext?: Uint8Array }>;
}
export type AwsCommandCtor = new (input: Record<string, unknown>) => unknown;

/** `awsKms({ client: new KMSClient({}), keyId: 'alias/app', EncryptCommand, DecryptCommand })`. */
export function awsKms(opts: { client: AwsKmsLike; keyId: string; EncryptCommand: AwsCommandCtor; DecryptCommand: AwsCommandCtor }): KmsClient {
  return {
    name: 'aws-kms',
    async wrap(dataKey) {
      const out = await opts.client.send(new opts.EncryptCommand({ KeyId: opts.keyId, Plaintext: dataKey, EncryptionContext: CONTEXT }));
      if (!out.CiphertextBlob) throw new Error('AWS KMS Encrypt returned no CiphertextBlob');
      return out.CiphertextBlob;
    },
    async unwrap(wrapped) {
      // KeyId pins decryption to our key (a blob from another key is refused).
      const out = await opts.client.send(new opts.DecryptCommand({ KeyId: opts.keyId, CiphertextBlob: wrapped, EncryptionContext: CONTEXT }));
      if (!out.Plaintext) throw new Error('AWS KMS Decrypt returned no Plaintext');
      return out.Plaintext;
    },
  };
}

// ── Google Cloud KMS (@google-cloud/kms KeyManagementServiceClient) ────────

export interface GcpKmsLike {
  encrypt(req: { name: string; plaintext: Uint8Array; additionalAuthenticatedData?: Uint8Array }): Promise<[{ ciphertext?: Uint8Array | string | null }, ...unknown[]]>;
  decrypt(req: { name: string; ciphertext: Uint8Array; additionalAuthenticatedData?: Uint8Array }): Promise<[{ plaintext?: Uint8Array | string | null }, ...unknown[]]>;
}

const gcpAad = new TextEncoder().encode(CONTEXT.purpose);
const bytes = (v: Uint8Array | string): Uint8Array => (typeof v === 'string' ? Buffer.from(v, 'base64') : v);

/** `gcpKms({ client: new KeyManagementServiceClient(), keyName: 'projects/…/cryptoKeys/app' })`. */
export function gcpKms(opts: { client: GcpKmsLike; keyName: string }): KmsClient {
  return {
    name: 'gcp-kms',
    async wrap(dataKey) {
      const [res] = await opts.client.encrypt({ name: opts.keyName, plaintext: dataKey, additionalAuthenticatedData: gcpAad });
      if (!res.ciphertext) throw new Error('GCP KMS encrypt returned no ciphertext');
      return bytes(res.ciphertext);
    },
    async unwrap(wrapped) {
      const [res] = await opts.client.decrypt({ name: opts.keyName, ciphertext: wrapped, additionalAuthenticatedData: gcpAad });
      if (!res.plaintext) throw new Error('GCP KMS decrypt returned no plaintext');
      return bytes(res.plaintext);
    },
  };
}

// ── Azure Key Vault (@azure/keyvault-keys CryptographyClient) ──────────────

export interface AzureCryptoLike {
  wrapKey(algorithm: string, key: Uint8Array): Promise<{ result: Uint8Array }>;
  unwrapKey(algorithm: string, encryptedKey: Uint8Array): Promise<{ result: Uint8Array }>;
}

/** `azureKeyVault({ client: new CryptographyClient(keyId, credential) })` — RSA-OAEP-256 by default. */
export function azureKeyVault(opts: { client: AzureCryptoLike; algorithm?: 'RSA-OAEP-256' | 'RSA-OAEP' | 'A256KW' }): KmsClient {
  const alg = opts.algorithm ?? 'RSA-OAEP-256';
  return {
    name: 'azure-key-vault',
    async wrap(dataKey) {
      return (await opts.client.wrapKey(alg, dataKey)).result;
    },
    async unwrap(wrapped) {
      return (await opts.client.unwrapKey(alg, wrapped)).result;
    },
  };
}
