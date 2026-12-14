import { describe, it, expect } from 'vitest';
import * as configModule from './config';
const { validateConfig, resolveConfig, DEFAULT_CONFIG } = configModule;

// Debug: log what's available
console.log('configModule keys:', Object.keys(configModule));
console.log('validateConfig type:', typeof validateConfig);
console.log('resolveConfig type:', typeof resolveConfig);

describe('validateConfig', () => {
  it('returns no errors for default config', () => {
    const config = resolveConfig({});
    const errors = validateConfig(config);
    expect(errors).toEqual([]);
  });

  it('returns no errors for valid config', () => {
    const config = resolveConfig({
      rootDir: '/project',
      appDir: 'app',
      framework: 'react',
      output: 'standalone',
      defaultRuntime: 'node',
    });
    const errors = validateConfig(config);
    expect(errors).toEqual([]);
  });

  it('detects invalid defaultRuntime', () => {
    const config = { ...DEFAULT_CONFIG, defaultRuntime: 'invalid' as any };
    const errors = validateConfig(config);
    expect(errors.some((e) => e.includes('defaultRuntime'))).toBe(true);
  });

  it('detects invalid output mode', () => {
    const config = { ...DEFAULT_CONFIG, output: 'invalid' as any };
    const errors = validateConfig(config);
    expect(errors.some((e) => e.includes('output'))).toBe(true);
  });

  it('detects invalid framework', () => {
    const config = { ...DEFAULT_CONFIG, framework: 'angular' as any };
    const errors = validateConfig(config);
    expect(errors.some((e) => e.includes('framework'))).toBe(true);
  });

  it('accepts framework: react', () => {
    const errors = validateConfig({ ...DEFAULT_CONFIG, framework: 'react' });
    expect(errors.some((e) => e.includes('framework'))).toBe(false);
  });

  it.each(['vue', 'solid', 'svelte'])('rejects removed framework %s with a migration message', (fw) => {
    const errors = validateConfig({ ...DEFAULT_CONFIG, framework: fw as any });
    const msg = errors.find((e) => e.includes('framework'));
    expect(msg).toMatch(/React only/);
    expect(msg).toMatch(/0\.2\.x/);
  });

  it('rejects the removed PSX "pledge" framework with a migration message', () => {
    const errors = validateConfig({ ...DEFAULT_CONFIG, framework: 'pledge' as any });
    const msg = errors.find((e) => e.includes('framework'));
    expect(msg).toMatch(/PSX|\.psx/);
    expect(msg).toMatch(/HTTP service or WASM/);
  });

  it('rejects the removed cargo config key', () => {
    const errors = validateConfig({ ...DEFAULT_CONFIG, cargo: {} } as any);
    expect(errors.some((e) => e.startsWith('config.cargo was removed'))).toBe(true);
  });

  it('detects invalid bundler', () => {
    const config = { ...DEFAULT_CONFIG, bundler: 'parcel' as any };
    const errors = validateConfig(config);
    expect(errors.some((e) => e.includes('bundler'))).toBe(true);
  });

  it('detects non-boolean rsc', () => {
    const config = { ...DEFAULT_CONFIG, rsc: 'yes' as any };
    const errors = validateConfig(config);
    expect(errors.some((e) => e.includes('rsc'))).toBe(true);
  });

  it('detects invalid siteUrl', () => {
    const config = { ...DEFAULT_CONFIG, siteUrl: 'not-a-url' };
    const errors = validateConfig(config);
    expect(errors.some((e) => e.includes('siteUrl'))).toBe(true);
  });

  it('accepts valid siteUrl', () => {
    const config = { ...DEFAULT_CONFIG, siteUrl: 'https://example.com' };
    const errors = validateConfig(config);
    expect(errors.some((e) => e.includes('siteUrl'))).toBe(false);
  });

  it('detects invalid rateLimit config', () => {
    const config = { ...DEFAULT_CONFIG, rateLimit: { maxTokens: -1 } as any };
    const errors = validateConfig(config);
    expect(errors.some((e) => e.includes('maxTokens'))).toBe(true);
  });

  it('detects invalid plugins array', () => {
    const config = { ...DEFAULT_CONFIG, plugins: 'not-an-array' as any };
    const errors = validateConfig(config);
    expect(errors.some((e) => e.includes('plugins'))).toBe(true);
  });

  it('detects plugin without name', () => {
    const config = { ...DEFAULT_CONFIG, plugins: [{ hook: () => {} }] as any };
    const errors = validateConfig(config);
    expect(errors.some((e) => e.includes('name'))).toBe(true);
  });

  it('detects empty rootDir', () => {
    const config = { ...DEFAULT_CONFIG, rootDir: '' };
    const errors = validateConfig(config);
    expect(errors.some((e) => e.includes('rootDir'))).toBe(true);
  });

  it('detects multiple errors', () => {
    const config = {
      ...DEFAULT_CONFIG,
      rootDir: '',
      defaultRuntime: 'invalid' as any,
      output: 'invalid' as any,
    };
    const errors = validateConfig(config);
    expect(errors.length).toBeGreaterThanOrEqual(3);
  });

  it('rejects an unknown security profile', () => {
    const config = { ...DEFAULT_CONFIG, security: 'paranoid' as any };
    const errors = validateConfig(config);
    expect(errors.some((e) => e.includes('security'))).toBe(true);
  });
});

describe("security: 'strict' profile", () => {
  it('applies strict defaults', () => {
    const config = resolveConfig({ security: 'strict' });
    expect(config.securityHeaders).toBe(true);
    expect(config.csrf).toBe(true);
    expect(config.bruteForceProtection).toBe(true);
    expect(config.cspReportOnly).toBe(false);
    expect(config.supplyChain).toBe('strict');
    expect(config.rateLimit).toEqual({
      maxTokens: 60,
      refillRate: 5,
      methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
    });
  });

  it('keeps a user-provided rateLimit object', () => {
    const config = resolveConfig({ security: 'strict', rateLimit: { maxTokens: 5 } });
    expect(config.rateLimit).toEqual({ maxTokens: 5 });
  });

  it('throws when the user explicitly disables a protection', () => {
    expect(() => resolveConfig({ security: 'strict', csrf: false })).toThrow(/csrf/);
    expect(() => resolveConfig({ security: 'strict', securityHeaders: false })).toThrow(/securityHeaders/);
    expect(() => resolveConfig({ security: 'strict', cspReportOnly: true })).toThrow(/cspReportOnly/);
    expect(() => resolveConfig({ security: 'strict', supplyChain: 'off' })).toThrow(/supplyChain/);
    expect(() => resolveConfig({ security: 'strict', rateLimit: false })).toThrow(/rateLimit/);
    expect(() => resolveConfig({ security: 'strict', bruteForceProtection: false })).toThrow(/bruteForceProtection/);
  });

  it('strict + configured session requires a revocation-capable store (C-21)', () => {
    const session = { secret: 'x'.repeat(40) };
    expect(() => resolveConfig({ security: 'strict', session })).toThrow(/session without a revocation-capable store/);
    expect(() => resolveConfig({ security: 'strict', session: { ...session, store: 'memory' } })).toThrow(
      /revocation-capable store/,
    );
    // A real store satisfies strict.
    expect(() =>
      resolveConfig({ security: 'strict', session: { ...session, store: 'redis' } }),
    ).not.toThrow();
    const kv = { get: async () => null, set: async () => {}, delete: async () => {} };
    expect(() =>
      resolveConfig({ security: 'strict', session: { ...session, store: kv } }),
    ).not.toThrow();
    // Apps that never configure sessions are unaffected.
    expect(() => resolveConfig({ security: 'strict' })).not.toThrow();
  });

  it('leaves standard profile untouched', () => {
    const config = resolveConfig({ csrf: false });
    expect(config.csrf).toBe(false);
    expect(config.supplyChain).toBeUndefined();
  });
});

describe("render: 'html' (docs/design/html-renderer-and-sprouts.md)", () => {
  it('turns Server Components off unless rsc: true is explicit', () => {
    const config = resolveConfig({ render: 'html' });
    expect(config.rsc).toBe(false);
    expect(validateConfig(config)).toEqual([]);
    expect(resolveConfig({}).rsc).toBe(true);
  });

  it('reports the settings it cannot honour', () => {
    expect(validateConfig(resolveConfig({ render: 'html', rsc: true })).join('\n')).toMatch(/without React Server Components/);
    expect(validateConfig(resolveConfig({ render: 'html', ppr: true })).join('\n')).toMatch(/ppr is not supported/);
    expect(validateConfig(resolveConfig({ render: 'html', hydration: 'full' })).join('\n')).toMatch(/hydration 'full'/);
    expect(validateConfig(resolveConfig({ render: 'html', hydration: 'islands' }))).toEqual([]);
    expect(validateConfig(resolveConfig({ render: 'vue' as never })).join('\n')).toMatch(/config.render must be/);
  });
});
