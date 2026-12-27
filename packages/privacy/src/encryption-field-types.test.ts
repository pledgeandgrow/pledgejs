import { describe, expect, it } from 'vitest';
import { EncryptionManager } from './encryption';

/** 2026-12-17 audit #46: an encrypted string '5551234' came back as the number 5551234. */
describe('encryptField / decryptField keep the value type', () => {
  const m = new EncryptionManager({ key: 'k'.repeat(32) });

  it.each([
    ['5551234'], ['true'], ['null'], ['"quoted"'], ['{"a":1}'], ['plain'],
    [5551234], [true], [false], [0], [{ a: [1, 'x'] }], [[1, 2]],
  ])('round-trips %j', (value) => {
    const enc = m.encryptField({ id: 1, phone: value }, 'phone');
    expect(enc).not.toHaveProperty('phone');
    expect(m.decryptField(enc, 'phone').phone).toEqual(value);
  });

  it('reads values written by the old format (strings raw, others JSON)', () => {
    const legacyString = { phone__encrypted: m.encrypt('hello') };
    expect(m.decryptField(legacyString, 'phone').phone).toBe('hello');
    const legacyObject = { prefs__encrypted: m.encrypt(JSON.stringify({ a: 1 })) };
    expect(m.decryptField(legacyObject, 'prefs').prefs).toEqual({ a: 1 });
  });
});
