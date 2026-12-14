/**
 * ROADMAP goal 60: fields marked as personal data cannot be logged,
 * serialised to analytics or sent to third parties without a consent check.
 */
import { describe, it, expect } from 'vitest';
import type { PledgeRequest } from 'pledgestack-shared';
import {
  pii, assertPiiConsent, createThirdPartySender, PiiConsentError, PIIRedactor, ConsentManager,
} from './index';

function reqWithCookie(cookie: string): PledgeRequest {
  const eq = cookie.indexOf('=');
  const cookies = { [cookie.slice(0, eq)]: cookie.slice(eq + 1) };
  return { url: new URL('http://localhost/'), method: 'GET', headers: { cookie }, params: {}, query: {}, cookies } as PledgeRequest;
}

describe('goal 60: third-party senders need consent for PII', () => {
  it('refuses a payload with pii() values when there is no consent', async () => {
    const sent: unknown[] = [];
    const track = createThirdPartySender((p: unknown) => { sent.push(p); }, { destination: 'analytics' });
    await expect(track({ event: 'signup', email: pii('ada@example.com') })).rejects.toBeInstanceOf(PiiConsentError);
    await expect(track({ event: 'signup', email: pii('ada@example.com') }, false)).rejects.toThrow(/no analytics consent/);
    expect(sent).toEqual([]);
  });

  it('sends non-personal payloads without a consent check', async () => {
    const sent: unknown[] = [];
    const track = createThirdPartySender((p: unknown) => { sent.push(p); }, { destination: 'analytics' });
    await track({ event: 'pageview', path: '/pricing' });
    expect(sent).toEqual([{ event: 'pageview', path: '/pricing' }]);
  });

  it('reveals values only for a consented send', async () => {
    const sent: unknown[] = [];
    const crm = createThirdPartySender((p: unknown) => { sent.push(p); }, { destination: 'crm', category: 'marketing' });
    await crm({ email: pii('ada@example.com') }, () => true);
    expect(sent).toEqual([{ email: 'ada@example.com' }]);
  });

  it('works with ConsentManager + request (category-specific)', async () => {
    const manager = new ConsentManager();
    const state = manager.createConsentState({ analytics: true, marketing: false });
    const cookie = manager.consentCookie(state).split(';')[0];
    const req = reqWithCookie(cookie);
    expect(manager.hasConsent(req, 'analytics')).toBe(true);
    const payload = { user: { name: pii('Ada') } };
    await expect(assertPiiConsent(payload, { destination: 'a', category: 'analytics', consent: { manager, req } }))
      .resolves.toEqual({ user: { name: 'Ada' } });
    await expect(assertPiiConsent(payload, { destination: 'm', category: 'marketing', consent: { manager, req } }))
      .rejects.toBeInstanceOf(PiiConsentError);
  });

  it("withoutConsent: 'redact' sends [PII] placeholders instead", async () => {
    const sent: unknown[] = [];
    const track = createThirdPartySender((p: unknown) => { sent.push(p); }, { destination: 'errors', withoutConsent: 'redact' });
    await track({ message: 'boom', email: pii('ada@example.com') });
    expect(sent).toEqual([{ message: 'boom', email: '[PII]' }]);
  });

  it('serialising a marked value never carries the data', () => {
    expect(JSON.stringify({ email: pii('ada@example.com') })).toBe('{"email":"[PII]"}');
  });

  it('PIIRedactor (log redaction) redacts pii() values', () => {
    const r = new PIIRedactor();
    expect(r.redactObject({ note: pii('free text about Ada'), ok: 1 })).toEqual({ note: '[PII]', ok: 1 });
  });
});
