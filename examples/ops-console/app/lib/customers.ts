import { createRepository, GLOBAL_SCOPE, schemaDataCollector, sql, type Database, type FieldKeyring } from '@pledgestack/kit';
import { GDPRManager, defineRetention, runRetention, type RetentionRunResult } from 'pledgestack/privacy';
import { maskEmail, maskName, maskPhone, maskText } from './masking';
import { Customer, Order, Refund, type CustomerRow } from './schema';
import type { KvStore } from './kv-store';

export function customerRepo(db: Database, keyring: FieldKeyring) {
  return createRepository(db, Customer, { keyring });
}

export async function getCustomer(db: Database, keyring: FieldKeyring, id: string): Promise<CustomerRow | null> {
  return customerRepo(db, keyring).get(GLOBAL_SCOPE, id);
}

/** What a customer row looks like on screen without a reveal grant. */
export interface CustomerView {
  id: string;
  name: string;
  email: string;
  phone: string;
  address: string;
  country: string;
  plan: string;
  created_at: Date;
  last_seen_at?: Date;
  erased: boolean;
  masked: boolean;
}

export function customerView(c: CustomerRow, reveal: boolean): CustomerView {
  const erased = c.erased_at !== undefined;
  const show = reveal && !erased;
  return {
    id: c.id,
    name: erased ? '[erased]' : show ? c.name ?? '—' : maskName(c.name),
    email: erased ? '[erased]' : show ? c.email ?? '—' : maskEmail(c.email),
    phone: erased ? '[erased]' : show ? c.phone ?? '—' : maskPhone(c.phone),
    address: erased ? '[erased]' : show ? c.address ?? '—' : maskText(c.address),
    country: c.country,
    plan: c.plan,
    created_at: c.created_at,
    last_seen_at: c.last_seen_at,
    erased,
    masked: !show,
  };
}

// ── Reveal grants ────────────────────────────────────────────────────────────

/** How long unmasked PII stays visible after a reveal (one ticket's worth). */
export const REVEAL_TTL_MS = 5 * 60_000;

const grantKey = (sessionId: string, customerId: string) => `reveal:${sessionId}:${customerId}`;

/**
 * A reveal is scoped to one session and one customer and expires: the
 * audit log records who looked at whose data and when, and a stolen
 * session cannot dump every customer by replaying one click.
 */
export async function grantReveal(kv: KvStore, sessionId: string, customerId: string, ttlMs = REVEAL_TTL_MS): Promise<void> {
  await kv.set(grantKey(sessionId, customerId), String(Date.now() + ttlMs), ttlMs);
}

export async function hasReveal(kv: KvStore, sessionId: string | undefined, customerId: string): Promise<boolean> {
  if (!sessionId) return false;
  return (await kv.get(grantKey(sessionId, customerId))) !== null;
}

// ── GDPR: export (Art. 15) and erasure (Art. 17) ─────────────────────────────

/** Financial records are kept for 7 years (anonymised), so refunds are retained on erasure. */
export const FINANCIAL_RETENTION = 'financial records are kept for 7 years (tax law)';

export function gdprFor(db: Database, keyring: FieldKeyring): GDPRManager {
  const gdpr = new GDPRManager();
  // The profile: personal columns set to NULL, the row (and its id) stays for the orders that point at it.
  gdpr.registerCollector(schemaDataCollector(db, Customer, { mode: 'anonymize', keyring }));
  gdpr.registerCollector(schemaDataCollector(db, Order, { canDelete: false, retentionReason: FINANCIAL_RETENTION }));
  gdpr.registerCollector(schemaDataCollector(db, Refund, { canDelete: false, retentionReason: FINANCIAL_RETENTION }));
  return gdpr;
}

/** Erases a customer: anonymises the profile and stamps `erased_at`. Idempotent. */
export async function eraseCustomer(db: Database, keyring: FieldKeyring, id: string, now = new Date()) {
  const result = await gdprFor(db, keyring).deleteData(id);
  await db.execute(sql`UPDATE customers SET erased_at = COALESCE(erased_at, ${now.toISOString()}) WHERE id = ${id}`);
  return result;
}

// ── Retention ────────────────────────────────────────────────────────────────

/**
 * Customers not seen for three years are anonymised; expired key-value
 * rows (sessions, grants, lockouts) are dropped. The audit log has its own
 * pruning with a chain anchor (app/lib/audit.ts).
 */
export const RETENTION = defineRetention([
  { schema: Customer, column: 'last_seen_at', keep: '1095d', action: 'anonymize', columns: ['name', 'email', 'phone', 'address'] },
  { table: 'kv_store', column: 'expires_at', keep: '1d', format: 'epoch-ms' },
]);

export async function applyRetention(db: Database, now = Date.now()): Promise<RetentionRunResult[]> {
  // The privacy bundle declares its own copy of the SqlQuery type, so kit's
  // Database does not type-check against it (FRICTION.md): same runtime shape.
  const results = await runRetention(db as unknown as Parameters<typeof runRetention>[0], RETENTION, { now });
  // Anonymised by retention counts as erased for the UI and for later runs.
  await db.execute(sql`UPDATE customers SET erased_at = ${new Date(now).toISOString()} WHERE erased_at IS NULL AND name IS NULL AND email IS NULL`);
  await db.execute(sql`INSERT INTO retention_runs (ran_at, results) VALUES (${new Date(now).toISOString()}, ${JSON.stringify(results)})`);
  return results;
}
