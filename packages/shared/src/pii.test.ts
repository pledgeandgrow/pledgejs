/** ROADMAP goals 58 (IP truncation) and 60 (pii() markers). */
import { describe, it, expect } from 'vitest';
import { inspect } from 'node:util';
import {
  pii, isPii, revealPii, containsPii, redactPii, revealAllPii, markPiiFields, piiCategory,
  truncateIp, ipForLog, PII_REDACTED,
} from './pii';

describe('goal 58: truncateIp / ipForLog', () => {
  it('IPv4 → /24, IPv6 → /48, mapped IPv4 handled, junk redacted', () => {
    expect(truncateIp('203.0.113.77')).toBe('203.0.113.0');
    expect(truncateIp('::ffff:198.51.100.9')).toBe('198.51.100.0');
    expect(truncateIp('2001:db8:85a3:1234:5678:8a2e:370:7334')).toBe('2001:db8:85a3::');
    expect(truncateIp('2001:db8::1')).toBe('2001:db8:0::');
    expect(truncateIp('[2001:db8:abcd:12::1]:443')).toBe('2001:db8:abcd::');
    expect(truncateIp('fe80::1%eth0')).toBe('fe80:0:0::');
    expect(truncateIp('unknown')).toBe('[redacted]');
  });

  it('truncates by default, omits on request, full only via unsafe.fullIpLogging', () => {
    expect(ipForLog('203.0.113.77')).toBe('203.0.113.0');
    expect(ipForLog('203.0.113.77', { logging: { ip: 'omit' } })).toBeUndefined();
    expect(ipForLog('203.0.113.77', { unsafe: { fullIpLogging: true } })).toBe('203.0.113.77');
    expect(ipForLog(undefined)).toBeUndefined();
  });
});

describe('goal 60: pii() markers', () => {
  it('a marked value never serialises or stringifies its data', () => {
    const email = pii('ada@example.com', 'email');
    expect(isPii(email)).toBe(true);
    expect(String(email)).toBe(PII_REDACTED);
    expect(`${email}`).toBe(PII_REDACTED);
    expect(JSON.stringify({ email })).toBe('{"email":"[PII]"}');
    expect(inspect(email)).toBe(PII_REDACTED);
    expect(revealPii(email)).toBe('ada@example.com');
    expect(piiCategory(email)).toBe('email');
    expect(pii(email)).toBe(email);
  });

  it('deep helpers find, redact and reveal marked values', () => {
    const payload = { event: 'signup', user: { email: pii('a@b.c'), plan: 'pro' }, tags: [pii('x')] };
    expect(containsPii(payload)).toBe(true);
    expect(containsPii({ a: 1, b: ['x'] })).toBe(false);
    expect(redactPii(payload)).toEqual({ event: 'signup', user: { email: '[PII]', plan: 'pro' }, tags: ['[PII]'] });
    expect(revealAllPii(payload)).toEqual({ event: 'signup', user: { email: 'a@b.c', plan: 'pro' }, tags: ['x'] });
  });

  it('markPiiFields marks the named columns of a row', () => {
    const row = markPiiFields({ id: 'u1', email: 'a@b.c', name: null }, ['email', 'name']);
    expect(isPii(row.email)).toBe(true);
    expect(row.name).toBeNull();
    expect(row.id).toBe('u1');
  });
});
