import { secretFromEnv, type Secret } from '@pledgestack/secret';
import { staticFieldKeyring, type FieldKeyring } from '@pledgestack/kit';

/**
 * Runtime configuration from the environment, validated once at boot. Every
 * secret is a `Secret` (throws if stringified or serialised) and revealed
 * only where a library needs the raw value. See `.env.example`.
 */
export interface OpsConfig {
  /** Session signing/encryption secret (PLEDGE_SESSION_SECRET, ≥ 32 chars). */
  sessionSecret: Secret<string>;
  /** Keys for the encrypted PII columns (phone, address, TOTP secrets). */
  keyring: FieldKeyring;
  dbPath: string;
  /** Seed demo data into an empty database (OPS_SEED=demo). */
  seed: 'demo' | 'none';
  /** OTLP/HTTP traces endpoint (OTEL_EXPORTER_OTLP_ENDPOINT); tracing is off without it. */
  otlpEndpoint?: string;
  serviceName: string;
  /** How often retention runs (OPS_RETENTION_EVERY_MS, default 6 h). */
  retentionEveryMs: number;
  /** Audit events older than this are pruned (OPS_AUDIT_KEEP_DAYS, default 730). */
  auditKeepDays: number;
}

const FIELD_KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * `OPS_FIELD_KEYS` is `id:base64key[,id:base64key…]`; the first entry
 * encrypts new values, the rest still decrypt (key rotation).
 */
export function parseFieldKeys(raw: Secret<string>): FieldKeyring {
  const entries = raw.reveal().split(',').map((s) => s.trim()).filter(Boolean);
  if (entries.length === 0) throw new Error('OPS_FIELD_KEYS is empty');
  const keys: Record<string, string> = {};
  for (const e of entries) {
    const i = e.indexOf(':');
    const id = e.slice(0, i);
    if (i < 1 || !FIELD_KEY_ID.test(id)) throw new Error('OPS_FIELD_KEYS: each entry is id:base64key');
    keys[id] = e.slice(i + 1);
  }
  return staticFieldKeyring(keys, entries[0].slice(0, entries[0].indexOf(':')));
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): OpsConfig {
  const sessionSecret = secretFromEnv('PLEDGE_SESSION_SECRET', env);
  if (sessionSecret.reveal().length < 32) throw new Error('PLEDGE_SESSION_SECRET must be at least 32 characters');
  const seed = env.OPS_SEED === 'demo' ? 'demo' : 'none';
  const num = (name: string, fallback: number) => {
    const v = env[name];
    if (v === undefined || v === '') return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`);
    return n;
  };
  return {
    sessionSecret,
    keyring: parseFieldKeys(secretFromEnv('OPS_FIELD_KEYS', env)),
    dbPath: env.OPS_DB_PATH ?? 'data/ops.sqlite',
    seed,
    otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT || undefined,
    serviceName: env.OTEL_SERVICE_NAME || 'ops-console',
    retentionEveryMs: num('OPS_RETENTION_EVERY_MS', 6 * 3_600_000),
    auditKeepDays: num('OPS_AUDIT_KEEP_DAYS', 730),
  };
}
