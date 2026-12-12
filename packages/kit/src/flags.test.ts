import { describe, expect, it } from 'vitest';
import { defineFlags, memoryFlagStore } from './flags';
import { HttpError } from './permissions';
import { tenantScope } from './tenancy';

const acme = tenantScope('acme');
const globex = tenantScope('globex');
const admin = { role: 'admin' };
const viewer = { role: 'viewer' };

function make() {
  const store = memoryFlagStore();
  const flags = defineFlags({
    newCheckout: { description: 'Hosted checkout v2' },
    betaReports: {},
    darkMode: { default: true },
  }, { store });
  return { flags, store };
}

describe('feature flags (ROADMAP-2 goal 174)', () => {
  it('default-off: an undeclared default and no rule means off, for everyone', async () => {
    const { flags } = make();
    for (const ctx of [{}, { tenant: acme, user: admin }, { tenant: 'globex', user: null }]) {
      expect(await flags.isEnabled('newCheckout', ctx)).toBe(false);
      expect(await flags.isEnabled('betaReports', ctx)).toBe(false);
      expect(await flags.isEnabled('darkMode', ctx)).toBe(true);
    }
    expect(await flags.clientFlags({ tenant: acme, user: admin })).toEqual(['darkMode']);
    // @ts-expect-error unknown flags are type errors
    await expect(flags.isEnabled('nope', {})).rejects.toThrow(/unknown feature flag/);
  });

  it('tenant scope: on for one tenant only', async () => {
    const { flags } = make();
    await flags.set('newCheckout', { tenant: 'acme' }, true);
    expect(await flags.isEnabled('newCheckout', { tenant: acme, user: viewer })).toBe(true);
    expect(await flags.isEnabled('newCheckout', { tenant: 'acme' })).toBe(true);
    expect(await flags.isEnabled('newCheckout', { tenant: globex, user: viewer })).toBe(false);
    expect(await flags.isEnabled('newCheckout', { user: viewer })).toBe(false);
  });

  it('role scope: on for a role in every tenant; several roles count', async () => {
    const { flags } = make();
    await flags.set('betaReports', { role: 'admin' }, true);
    expect(await flags.isEnabled('betaReports', { tenant: acme, user: admin })).toBe(true);
    expect(await flags.isEnabled('betaReports', { tenant: globex, user: admin })).toBe(true);
    expect(await flags.isEnabled('betaReports', { tenant: acme, user: viewer })).toBe(false);
    expect(await flags.isEnabled('betaReports', { tenant: acme, user: { roles: ['viewer', 'admin'] } })).toBe(true);
    expect(await flags.isEnabled('betaReports', { tenant: acme, user: null })).toBe(false);
  });

  it('most specific rule wins: tenant+role, then tenant, then role, then default', async () => {
    const { flags, store } = make();
    await flags.set('betaReports', { role: 'admin' }, true);
    await flags.set('betaReports', { tenant: 'globex' }, false);
    expect(await flags.isEnabled('betaReports', { tenant: globex, user: admin })).toBe(false);
    await flags.set('betaReports', { tenant: 'globex', role: 'admin' }, true);
    expect(await flags.isEnabled('betaReports', { tenant: globex, user: admin })).toBe(true);
    expect(await flags.isEnabled('betaReports', { tenant: globex, user: viewer })).toBe(false);
    await flags.set('darkMode', { tenant: 'acme' }, false);
    expect(await flags.isEnabled('darkMode', { tenant: acme })).toBe(false);
    await flags.clear('darkMode', { tenant: 'acme' });
    expect(await flags.isEnabled('darkMode', { tenant: acme })).toBe(true);
    // set() replaces a rule instead of stacking it.
    await flags.set('betaReports', { role: 'admin' }, false);
    expect(store.all.filter((r) => r.flag === 'betaReports' && r.role === 'admin' && !r.tenant)).toHaveLength(1);
    expect(await flags.isEnabled('betaReports', { tenant: acme, user: admin })).toBe(false);
  });

  it('server-side enforcement: assert and guard answer 404 when off', async () => {
    const { flags } = make();
    const handler = flags.guard('newCheckout', async (ctx: { tenant: string }) => `ok ${ctx.tenant}`);
    await expect(handler({ tenant: 'acme' })).rejects.toMatchObject({ status: 404 });
    await expect(flags.assert('newCheckout', { tenant: 'acme' })).rejects.toBeInstanceOf(HttpError);
    await flags.set('newCheckout', { tenant: 'acme' }, true);
    await expect(handler({ tenant: 'acme' })).resolves.toBe('ok acme');
    await expect(flags.assert('newCheckout', { tenant: 'acme' })).resolves.toBeUndefined();
  });

  it('rejects malformed names and scopes', async () => {
    expect(() => defineFlags({ 'Bad Name': {} })).toThrow(/invalid flag name/);
    const { flags } = make();
    await expect(flags.set('newCheckout', {}, true)).rejects.toThrow(/needs a tenant, a role/);
    await expect(flags.set('newCheckout', { tenant: 'a b' }, true)).rejects.toThrow(/invalid flag scope/);
  });
});
