import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkBreachedPassword, CredentialStuffingDetector, NewDeviceNotifier, truncateIp, validateNewPassword, type NewDeviceNotice } from './account-takeover';
import { validatePasswordStrength } from './index';
import { InMemorySecurityStore } from './security-store';

/** ROADMAP-2 goal 154 — account-takeover protections. */
describe('CredentialStuffingDetector', () => {
  it('blocks a source that fails against many accounts, not one user mistyping', async () => {
    const d = new CredentialStuffingDetector({ store: new InMemorySecurityStore(), maxAccountsPerSource: 3 });
    const t = 1_000_000;
    for (let i = 0; i < 4; i++) expect((await d.recordFailure('10.0.0.1', 'alice', t + i)).blocked).toBe(false);
    for (const acct of ['bob', 'carol']) expect((await d.recordFailure('203.0.113.9', acct, t)).blocked).toBe(false);
    await d.recordFailure('203.0.113.9', 'dave', t);
    const v = await d.recordFailure('203.0.113.9', 'erin', t + 1);
    expect(v).toMatchObject({ blocked: true, reason: 'many-accounts' });
    expect((await d.check('203.0.113.9', t + 2)).blocked).toBe(true);
    expect((await d.check('10.0.0.1', t + 2)).blocked).toBe(false);
    // the block lifts after blockMs
    expect((await d.check('203.0.113.9', t + 2 + 60 * 60_000)).blocked).toBe(false);
  });

  it('also blocks a flood of failures against one account, and forgets outside the window', async () => {
    const d = new CredentialStuffingDetector({ store: new InMemorySecurityStore(), maxFailuresPerSource: 5, windowMs: 1000 });
    for (let i = 0; i < 5; i++) await d.recordFailure('s', 'alice', i * 300);
    expect((await d.check('s', 1500)).blocked).toBe(false);
    for (let i = 0; i < 6; i++) await d.recordFailure('s', 'alice', 2000 + i);
    expect(await d.check('s', 2010)).toMatchObject({ blocked: true, reason: 'many-failures' });
  });

  it('keeps account names out of the store', async () => {
    const store = new InMemorySecurityStore();
    const seen: string[] = [];
    const spy = { get: (k: string) => store.get(k), delete: (k: string) => store.delete(k), set: (k: string, v: string, t?: number) => (seen.push(k + v), store.set(k, v, t)) };
    await new CredentialStuffingDetector({ store: spy }).recordFailure('198.51.100.7', 'alice@example.com', 1);
    expect(seen.join()).not.toContain('alice');
    expect(seen.join()).not.toContain('198.51.100.7');
  });
});

describe('checkBreachedPassword (k-anonymity)', () => {
  const sha1 = (s: string) => createHash('sha1').update(s).digest('hex').toUpperCase();

  it('sends only the 5-char SHA-1 prefix with padding, and finds the suffix', async () => {
    const hash = sha1('password1');
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      return new Response(`0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n${hash.slice(5)}:2413945\r\nFFFFF00000000000000000000000000000:0\r\n`);
    }) as unknown as typeof fetch;
    const r = await checkBreachedPassword('password1', { fetch: fake });
    expect(r).toEqual({ checked: true, breached: true, count: 2413945 });
    expect(calls[0].url).toBe(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
    expect(calls[0].url).not.toContain(hash.slice(5));
    expect(calls[0].headers['Add-Padding']).toBe('true');
  });

  it('padding rows (count 0) and absent suffixes are not breaches; outages fail open with checked:false', async () => {
    const hash = sha1('a-long-unique-passphrase');
    const padded = (async () => new Response(`${hash.slice(5)}:0\n`)) as unknown as typeof fetch;
    expect(await checkBreachedPassword('a-long-unique-passphrase', { fetch: padded })).toEqual({ checked: true, breached: false, count: 0 });
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    expect(await checkBreachedPassword('x', { fetch: down })).toEqual({ checked: false, breached: false, count: 0 });
    const err = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    expect((await checkBreachedPassword('x', { fetch: err })).checked).toBe(false);
  });
});

describe('NewDeviceNotifier', () => {
  it('notifies once per unseen device, with a truncated IP, and stores only HMACs', async () => {
    const store = new InMemorySecurityStore();
    const keys: string[] = [];
    const spy = { get: (k: string) => store.get(k), delete: (k: string) => store.delete(k), set: (k: string, v: string, t?: number) => (keys.push(k), store.set(k, v, t)) };
    const notices: NewDeviceNotice[] = [];
    const n = new NewDeviceNotifier({ store: spy, secret: 's3cret', notify: (x) => void notices.push(x) });
    expect(await n.onLogin({ userId: 'u1', deviceId: 'dev-laptop', ip: '203.0.113.77', userAgent: 'Firefox' })).toEqual({ newDevice: true });
    expect(await n.onLogin({ userId: 'u1', deviceId: 'dev-laptop', ip: '203.0.113.77' })).toEqual({ newDevice: false });
    expect(await n.onLogin({ userId: 'u2', deviceId: 'dev-laptop' })).toEqual({ newDevice: true });
    expect(notices).toHaveLength(2);
    expect(notices[0]).toMatchObject({ userId: 'u1', userAgent: 'Firefox', ipPrefix: '203.0.113.0/24' });
    expect(keys.join()).not.toContain('dev-laptop');
  });

  it('truncates IPv6 to /48', () => {
    expect(truncateIp('2001:db8:85a3:8d3:1319:8a2e:370:7348')).toBe('2001:db8:85a3::/48');
    expect(truncateIp(undefined)).toBeUndefined();
  });
});

describe('validateNewPassword', () => {
  it('runs the breach check by default and lets callers opt out', async () => {
    const pw = 'Correct-Horse-9-Battery';
    const hash = createHash('sha1').update(pw).digest('hex').toUpperCase();
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response(`${hash.slice(5)}:12\n`);
    }) as unknown as typeof fetch;
    const on = await validateNewPassword(pw, validatePasswordStrength, { breachedCheck: { fetch: fake } });
    expect(on.valid).toBe(false);
    expect(on.issues.join()).toMatch(/data breach/);
    const off = await validateNewPassword(pw, validatePasswordStrength, { breachedCheck: false });
    expect(off).toEqual({ valid: true, issues: [], breach: null });
    expect(calls).toBe(1);
  });
});
