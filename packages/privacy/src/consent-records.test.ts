/** ROADMAP-2 goal 160: consent records with versioned policy text, kept as evidence. */
import { describe, expect, it } from 'vitest';
import { openSqlite } from '@pledgestack/kit';
import { sha256Hex } from 'pledgestack-shared';
import { ConsentManager } from './consent';
import { consentEventsTableSql, createConsentLedger, memoryConsentStore, sqlConsentStore, type ConsentEventStore } from './consent-records';

const V1 = 'We count page views and, with your consent, use analytics cookies.';
const V2 = 'We count page views and, with your consent, use analytics and marketing cookies.';

function ledgerWith(store: ConsentEventStore, versions = [{ version: '2026-01', text: V1 }]) {
  let t = Date.parse('2026-03-01T10:00:00Z');
  const ledger = createConsentLedger({ policies: versions, store, now: () => (t += 60_000) });
  return ledger;
}

describe('goal 160: consent records', () => {
  it('giving consent records the policy version, its text hash, the source and a truncated IP', async () => {
    const store = memoryConsentStore();
    const ledger = ledgerWith(store);
    expect((await ledger.status('u1')).needsConsent).toBe(true);
    expect(await ledger.has('u1', 'analytics')).toBe(false);
    expect(await ledger.has('u1', 'necessary')).toBe(true);

    const e = await ledger.give('u1', { analytics: true }, { source: 'banner', ip: '203.0.113.77' });
    expect(e).toMatchObject({
      subject: 'u1',
      action: 'given',
      categories: { necessary: true, analytics: true, marketing: false, functional: false },
      policyVersion: '2026-01',
      policyHash: sha256Hex(V1),
      source: 'banner',
      ip: '203.0.113.0',
    });
    expect(JSON.stringify(store.events)).not.toContain('203.0.113.77');
    expect(await ledger.has('u1', 'analytics')).toBe(true);
    expect(await ledger.has('u1', 'marketing')).toBe(false);
  });

  it('changing consent keeps the other categories and appends, never rewrites', async () => {
    const store = memoryConsentStore();
    const ledger = ledgerWith(store);
    await expect(ledger.change('u1', { marketing: true })).rejects.toThrow(/has not given consent/);
    await ledger.give('u1', { analytics: true });
    const changed = await ledger.change('u1', { marketing: true }, { source: 'settings' });
    expect(changed.action).toBe('changed');
    expect(changed.categories).toEqual({ necessary: true, analytics: true, marketing: true, functional: false });
    // give() on a subject who answered before is a change too.
    expect((await ledger.give('u1', { functional: true })).action).toBe('changed');
    expect(store.events.map((x) => x.action)).toEqual(['given', 'changed', 'changed']);
  });

  it('withdrawing consent switches categories off; necessary stays on', async () => {
    const ledger = ledgerWith(memoryConsentStore());
    await ledger.give('u1', { analytics: true, marketing: true });
    const partly = await ledger.withdraw('u1', ['marketing']);
    expect(partly.action).toBe('withdrawn');
    expect(partly.categories).toEqual({ necessary: true, analytics: true, marketing: false, functional: false });
    const all = await ledger.withdraw('u1');
    expect(all.categories).toEqual({ necessary: true, analytics: false, marketing: false, functional: false });
    expect(await ledger.has('u1', 'analytics')).toBe(false);
  });

  it('a new policy version asks again; old answers stay valid evidence of what was agreed', async () => {
    const store = memoryConsentStore();
    await ledgerWith(store).give('u1', { analytics: true });
    const v2 = ledgerWith(store, [{ version: '2026-01', text: V1 }, { version: '2026-06', text: V2 }]);
    expect(await v2.status('u1')).toMatchObject({ policyVersion: '2026-01', current: false, needsConsent: true });
    expect(await v2.has('u1', 'analytics')).toBe(false);
    await v2.give('u1', { analytics: true, marketing: true });
    expect(await v2.has('u1', 'marketing')).toBe(true);
    const ev = await v2.evidence('u1');
    expect(ev.chainValid).toBe(true);
    expect(ev.policies).toEqual({ '2026-01': { text: V1, hash: sha256Hex(V1) }, '2026-06': { text: V2, hash: sha256Hex(V2) } });
    expect(ev.events.map((e) => e.policyVersion)).toEqual(['2026-01', '2026-06']);
    expect(ev.policyMismatches).toEqual([]);
  });

  it('evidence exposes edited records and edited policy text', async () => {
    const store = memoryConsentStore();
    const ledger = ledgerWith(store);
    await ledger.give('u1', { analytics: false });
    await ledger.change('u1', { marketing: true });
    // Someone flips a stored answer…
    store.events[0].categories.analytics = true;
    const ev = await ledger.evidence('u1');
    expect(ev.chainValid).toBe(false);
    expect(ev.brokenAt).toBe(0);
    // …or edits the policy text after people agreed to it.
    const edited = ledgerWith(memoryConsentStore(), [{ version: '2026-01', text: V1 }]);
    await edited.give('u2', { analytics: true });
    const store2 = memoryConsentStore();
    await ledgerWith(store2).give('u3', { analytics: true });
    const rewritten = createConsentLedger({ policies: [{ version: '2026-01', text: `${V1} (edited)` }], store: store2 });
    expect((await rewritten.evidence('u3')).policyMismatches).toEqual([0]);
  });

  it('rejects duplicate or empty policy versions and unknown versions', async () => {
    expect(() => createConsentLedger({ policies: [], store: memoryConsentStore() })).toThrow(/at least one/);
    expect(() => createConsentLedger({ policies: [{ version: 'a', text: 'x' }, { version: 'a', text: 'y' }], store: memoryConsentStore() })).toThrow(/twice/);
    const ledger = ledgerWith(memoryConsentStore());
    await expect(ledger.give('u1', {}, { policyVersion: 'nope' })).rejects.toThrow(/unknown policy version/);
    await expect(ledger.give('', {})).rejects.toThrow(/subject/);
  });

  it('concurrent answers from one subject keep one unbroken chain', async () => {
    const ledger = ledgerWith(memoryConsentStore());
    await Promise.all([ledger.give('u1', { analytics: true }), ledger.change('u1', { marketing: true }).catch(() => null), ledger.withdraw('u1', ['analytics'])]);
    expect((await ledger.evidence('u1')).chainValid).toBe(true);
  });

  it('the SQL store keeps the same evidence in a real database, and the cookie state matches ConsentManager', async () => {
    const db = await openSqlite();
    await db.exec(consentEventsTableSql());
    const ledger = ledgerWith(sqlConsentStore(db));
    await ledger.give('u1', { analytics: true }, { source: 'banner' });
    await ledger.withdraw('u1', ['analytics'], { source: 'settings' });
    await ledger.give('u2', { marketing: true });
    const ev = await ledger.evidence('u1');
    expect(ev.events.map((e) => e.action)).toEqual(['given', 'withdrawn']);
    expect(ev.chainValid).toBe(true);
    // Editing a row in the database breaks the chain.
    await db.exec(`UPDATE consent_events SET event = replace(event, '"source":"settings"', '"source":"admin"') WHERE seq = 2`);
    expect((await ledger.evidence('u1')).chainValid).toBe(false);

    const state = await ledger.cookieState('u2');
    const manager = new ConsentManager({ version: '2026-01', secret: 'k'.repeat(32) });
    const cookie = manager.consentCookie(state!);
    const value = cookie.split(';')[0].split('=').slice(1).join('=');
    expect(manager.hasConsent({ cookies: { __pledge_consent: value } } as never, 'marketing')).toBe(true);
    expect(await ledger.cookieState('nobody')).toBeNull();
    await db.close();
  });
});
