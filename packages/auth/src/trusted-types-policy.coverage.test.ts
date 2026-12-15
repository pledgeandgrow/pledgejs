import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

type Mod = typeof import('./trusted-types');

async function load(): Promise<Mod> {
  vi.resetModules();
  return import('./trusted-types');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('trusted-types policy (SSR / no trustedTypes)', () => {
  it('returns a pass-through policy and caches it globally', async () => {
    const tt = await load();
    const p = tt.createTrustedTypesPolicy({ policyName: 'ssr' });
    expect(p.name).toBe('ssr');
    expect(p.createHTML('<b>')).toBe('<b>');
    expect(p.createScript('1')).toBe('1');
    expect(p.createScriptURL('/a.js')).toBe('/a.js');

    const g = tt.getTrustedTypesPolicy({ policyName: 'first' });
    expect(tt.getTrustedTypesPolicy({ policyName: 'second' })).toBe(g);
    expect(g.name).toBe('first');
    expect(tt.trustedHTML('<i>')).toBe('<i>');
    expect(tt.trustedScript('x()')).toBe('x()');
    expect(tt.trustedScriptURL('/s.js')).toBe('/s.js');
  });
});

describe('trusted-types policy (browser with trustedTypes)', () => {
  let rules: Record<string, (input: string, sink: string) => string>;
  let createPolicy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    createPolicy = vi.fn((name: string, r: typeof rules) => {
      rules = r;
      return { name, ...r };
    });
    vi.stubGlobal('window', {
      trustedTypes: { createPolicy },
      location: { origin: 'https://app.example' },
    });
  });

  it('registers the named policy via window.trustedTypes', async () => {
    const tt = await load();
    tt.createTrustedTypesPolicy();
    expect(createPolicy).toHaveBeenCalledWith('pledge', expect.any(Object));
  });

  it('createScriptURL allows same-origin URLs only', async () => {
    const tt = await load();
    tt.createTrustedTypesPolicy({ policyName: 'app' });
    expect(rules.createScriptURL('/static/app.js', 'script.src')).toBe('/static/app.js');
    expect(rules.createScriptURL('https://app.example/x.js', 'script.src')).toBe('https://app.example/x.js');
    expect(rules.createScriptURL('https://evil.example/x.js', 'script.src')).toBe('');
    expect(rules.createScriptURL('//evil.example/x.js', 'script.src')).toBe('');
    expect(rules.createScriptURL('http://[bad', 'script.src')).toBe('');
  });

  // SECURITY WEAKNESS (reported, not fixed): sanitizeHTML / sanitizeScript are
  // identity functions, so the 'pledge' policy blesses any string for
  // innerHTML / eval sinks (e.g. '<img src=x onerror=alert(1)>').
  it.todo('createHTML should sanitize / reject script-bearing HTML');
  it.todo('createScript should reject arbitrary script text');
});
