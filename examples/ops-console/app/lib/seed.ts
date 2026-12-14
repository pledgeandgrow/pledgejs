import { createHmac } from 'node:crypto';
import { createRepository, GLOBAL_SCOPE, Money, sql, type Database, type FieldKeyring } from '@pledgestack/kit';
import { hashPassword } from 'pledgestack/auth';
import { Customer, Staff, type Role } from './schema';

/**
 * Demo data for local runs and the e2e suite (OPS_SEED=demo, empty
 * database only). Everything here is fictional: example.com addresses and
 * phone numbers from the reserved 555-01xx range.
 */

export interface DemoStaff {
  id: string;
  email: string;
  name: string;
  role: Role;
}

export const DEMO_STAFF: readonly DemoStaff[] = [
  { id: 'stf_ada', email: 'ada@ops.example', name: 'Ada Admin', role: 'admin' },
  { id: 'stf_grace', email: 'grace@ops.example', name: 'Grace Approver', role: 'admin' },
  { id: 'stf_sam', email: 'sam@ops.example', name: 'Sam Support', role: 'support' },
  { id: 'stf_vic', email: 'vic@ops.example', name: 'Vic Viewer', role: 'viewer' },
];

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/**
 * A demo user's TOTP secret, derived from OPS_DEMO_TOTP_SEED so the e2e
 * suite can compute codes. Real staff enrol with `enrollTOTP` instead.
 */
export function demoTotpSecret(seed: string, email: string): string {
  return base32(createHmac('sha256', seed).update(`totp|${email}`).digest().subarray(0, 20));
}

const FIRST = ['Amara', 'Bruno', 'Chen', 'Dana', 'Elif', 'Farid', 'Greta', 'Hiro', 'Ines', 'Jonas', 'Kofi', 'Lena', 'Mateo', 'Nadia', 'Omar', 'Priya', 'Quinn', 'Rosa', 'Sven', 'Tariq'];
const LAST = ['Okafor', 'Silva', 'Wang', 'Novak', 'Yilmaz', 'Haddad', 'Berg', 'Tanaka', 'Moreau', 'Keller'];
const COUNTRIES = ['GB', 'DE', 'FR', 'US', 'NL', 'SE', 'ES', 'IT'];
const PLANS = ['free', 'pro', 'enterprise'] as const;

export async function seedDemo(db: Database, keyring: FieldKeyring, opts: { password: string; totpSeed: string; now?: Date }): Promise<boolean> {
  const [{ n }] = await db.query<{ n: number }>(sql`SELECT COUNT(*) AS n FROM staff`);
  if (Number(n) > 0) return false;
  const now = opts.now ?? new Date();
  const staff = createRepository(db, Staff, { keyring });
  const hash = await hashPassword(opts.password);
  for (const s of DEMO_STAFF) {
    // Fixed ids so the seed, the docs and the e2e suite can name people.
    const enc = await staff.create(GLOBAL_SCOPE, { ...s, password_hash: hash, totp_secret: demoTotpSecret(opts.totpSeed, s.email), disabled: false });
    await db.execute(sql`UPDATE staff SET id = ${s.id} WHERE id = ${enc.id}`);
  }

  const customers = createRepository(db, Customer, { keyring });
  const day = 86_400_000;
  let orderNo = 1000;
  for (let i = 0; i < 40; i++) {
    const first = FIRST[i % FIRST.length];
    const last = LAST[(i * 7) % LAST.length];
    const created = new Date(now.getTime() - (400 - i * 9) * day);
    const c = await customers.create(GLOBAL_SCOPE, {
      name: `${first} ${last}`,
      email: `${first}.${last}${i}@example.com`.toLowerCase(),
      phone: `+1 202 555 01${String(i).padStart(2, '0')}`,
      address: `${10 + i} Example Street, Springfield`,
      country: COUNTRIES[i % COUNTRIES.length],
      plan: PLANS[i % 3],
      created_at: created,
      last_seen_at: new Date(now.getTime() - (i % 5) * day),
    });
    await db.execute(sql`UPDATE customers SET id = ${`cus_${String(i + 1).padStart(3, '0')}`} WHERE id = ${c.id}`);
    for (let k = 0; k < 1 + (i % 3); k++) {
      orderNo += 1;
      const total = Money.fromMinor(1999 + ((i * 3 + k) % 17) * 1500, 'USD');
      await db.execute(sql`INSERT INTO orders (id, customer_id, number, total, refunded, status, placed_at)
        VALUES (${`ord_${orderNo}`}, ${`cus_${String(i + 1).padStart(3, '0')}`}, ${`#${orderNo}`}, ${total.minor}, ${0}, ${k % 2 ? 'shipped' : 'paid'}, ${new Date(now.getTime() - (30 - k) * day - i * 3_600_000).toISOString()})`);
    }
  }
  // Two refunds waiting for an approver, raised by support.
  for (const [id, order, customer, amount, reason] of [
    ['ref_seed_1', 'ord_1001', 'cus_001', 1999, 'Duplicate charge reported by the customer'],
    ['ref_seed_2', 'ord_1004', 'cus_003', 2500, 'Item arrived damaged; photo in ticket 4411'],
  ] as const) {
    await db.execute(sql`INSERT INTO refunds (id, order_id, customer_id, amount, reason, status, requested_by, requested_at)
      VALUES (${id}, ${order}, ${customer}, ${amount}, ${reason}, 'pending', 'stf_sam', ${new Date(now.getTime() - 2 * 3_600_000).toISOString()})`);
  }
  return true;
}
