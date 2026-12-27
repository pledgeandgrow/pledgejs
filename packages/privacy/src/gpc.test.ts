/** Global Privacy Control is honoured by default (Sec-GPC: 1). */
import { describe, it, expect } from 'vitest';
import type { PledgeRequest } from 'pledgestack-shared';
import { ConsentManager } from './consent';
import { browserHasGpc, gpcWellKnown, gpcWellKnownResponse, hasGpcSignal } from './gpc';

const secret = 'x'.repeat(40);

function request(manager: ConsentManager, granted: Record<string, boolean> | null, headers: Record<string, string> = {}): PledgeRequest {
  const cookies: Record<string, string> = {};
  if (granted) {
    const cookie = manager.consentCookie(manager.createConsentState(granted));
    const [name, ...value] = cookie.split(';')[0].split('=');
    cookies[name] = value.join('=');
  }
  return { headers, cookies } as unknown as PledgeRequest;
}

describe('Global Privacy Control', () => {
  it('reads the signal from plain, mixed-case and Headers objects; only "1" counts', () => {
    expect(hasGpcSignal({ headers: { 'sec-gpc': '1' } })).toBe(true);
    expect(hasGpcSignal({ headers: { 'Sec-GPC': ' 1 ' } })).toBe(true);
    expect(hasGpcSignal({ headers: new Headers({ 'Sec-GPC': '1' }) })).toBe(true);
    expect(hasGpcSignal({ headers: { 'sec-gpc': ['1', '0'] } })).toBe(true);
    for (const v of ['0', 'true', '', '11']) expect(hasGpcSignal({ headers: { 'sec-gpc': v } })).toBe(false);
    expect(hasGpcSignal({ headers: {} })).toBe(false);
  });

  it('by default the signal refuses analytics and marketing, even with a consent cookie that grants them', () => {
    const m = new ConsentManager({ secret });
    const all = { analytics: true, marketing: true, functional: true };
    const without = request(m, all);
    expect(m.hasConsent(without, 'analytics')).toBe(true);
    expect(m.hasConsent(without, 'marketing')).toBe(true);

    const withGpc = request(m, all, { 'sec-gpc': '1' });
    expect(m.gpcApplies(withGpc)).toBe(true);
    expect(m.hasConsent(withGpc, 'analytics')).toBe(false);
    expect(m.hasConsent(withGpc, 'marketing')).toBe(false);
    // Not tracking: untouched.
    expect(m.hasConsent(withGpc, 'functional')).toBe(true);
    expect(m.hasConsent(withGpc, 'necessary')).toBe(true);
  });

  it('turning it off is an explicit setting', () => {
    const m = new ConsentManager({ secret, honorGpc: false });
    const req = request(m, { analytics: true }, { 'sec-gpc': '1' });
    expect(m.gpcApplies(req)).toBe(false);
    expect(m.hasConsent(req, 'analytics')).toBe(true);
  });

  it('the refused categories are configurable, but never an immutable one', () => {
    const m = new ConsentManager({ secret, gpcCategories: ['marketing'] });
    const req = request(m, { analytics: true, marketing: true }, { 'sec-gpc': '1' });
    expect(m.hasConsent(req, 'analytics')).toBe(true);
    expect(m.hasConsent(req, 'marketing')).toBe(false);
    expect(() => new ConsentManager({ gpcCategories: ['necessary'] })).toThrow(/immutable/);
  });

  it('serves /.well-known/gpc.json', async () => {
    expect(gpcWellKnown({ lastUpdate: '2026-12-15T10:00:00Z' })).toEqual({ gpc: true, lastUpdate: '2026-12-15' });
    const res = gpcWellKnownResponse({ lastUpdate: new Date(Date.UTC(2026, 0, 2)) });
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(await res.json()).toEqual({ gpc: true, lastUpdate: '2026-01-02' });
    expect(() => gpcWellKnown({ lastUpdate: 'nope' })).toThrow(/not a date/);
  });

  it('detects the browser signal', () => {
    expect(browserHasGpc({ globalPrivacyControl: true })).toBe(true);
    expect(browserHasGpc({ globalPrivacyControl: false })).toBe(false);
    expect(browserHasGpc({})).toBe(false);
    expect(browserHasGpc(undefined)).toBe(false);
  });
});
