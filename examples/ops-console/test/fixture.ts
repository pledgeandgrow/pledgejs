import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { staticFieldKeyring, type Database, type FieldKeyring } from '@pledgestack/kit';
import { migrate, openDatabase } from '../app/lib/db';
import { seedDemo } from '../app/lib/seed';

export const ROOT = join(import.meta.dirname, '..');
export const TEST_PASSWORD = `Unit-Test-${randomBytes(6).toString('hex')}`;
export const TOTP_SEED = randomBytes(16).toString('hex');

export function testKeyring(): FieldKeyring {
  return staticFieldKeyring({ t1: randomBytes(32).toString('base64') }, 't1');
}

/** A migrated in-memory database, optionally with the demo seed. */
export async function testDb(opts: { seed?: boolean; keyring?: FieldKeyring } = {}): Promise<{ db: Database; keyring: FieldKeyring }> {
  const db = await openDatabase(':memory:');
  await migrate(db, join(ROOT, 'migrations'));
  const keyring = opts.keyring ?? testKeyring();
  if (opts.seed) await seedDemo(db, keyring, { password: TEST_PASSWORD, totpSeed: TOTP_SEED });
  return { db, keyring };
}
