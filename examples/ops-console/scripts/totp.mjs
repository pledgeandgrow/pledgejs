#!/usr/bin/env node
/**
 * Current TOTP code of a DEMO account (local runs only):
 *   node scripts/totp.mjs sam@ops.example
 * Same derivation as app/lib/seed.ts `demoTotpSecret`.
 */
import { createHmac } from 'node:crypto';
import { generateTOTPCode } from 'pledgestack/auth';
import { loadAppEnv } from './env.mjs';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(bytes) {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
const email = process.argv[2];
const seed = process.env.OPS_DEMO_TOTP_SEED ?? loadAppEnv().env.OPS_DEMO_TOTP_SEED;
if (!email || !seed) {
  console.error('usage: node scripts/totp.mjs <demo email>  (needs OPS_DEMO_TOTP_SEED)');
  process.exit(2);
}
console.log(generateTOTPCode(base32(createHmac('sha256', seed).update(`totp|${email}`).digest().subarray(0, 20))));
