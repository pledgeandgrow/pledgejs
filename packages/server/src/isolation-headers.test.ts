import { describe, it, expect } from 'vitest';
import type { PledgeConfig } from 'pledgestack-shared';
import { applySecurityHeaders, isolationDefaults } from './security-headers';

/** ROADMAP-2 goal 145 — isolation headers by default, each with an opt-out. */
const base = { rootDir: '/', appDir: 'app', outDir: '.pledge' } as PledgeConfig;

describe('isolation headers', () => {
  it('sends COOP, CORP and Permissions-Policy by default, COEP only where safe', () => {
    const h = applySecurityHeaders({ 'Content-Type': 'text/html' }, base);
    expect(h['Cross-Origin-Opener-Policy']).toBe('same-origin-allow-popups');
    expect(h['Cross-Origin-Resource-Policy']).toBe('same-origin');
    expect(h['Permissions-Policy']).toMatch(/camera=\(\)/);
    expect(h['Permissions-Policy']).toMatch(/geolocation=\(\)/);
    // COEP would break third-party iframes (payment widgets) — not on by default.
    expect(h['Cross-Origin-Embedder-Policy']).toBeUndefined();
    const strict = applySecurityHeaders({}, { ...base, security: 'strict' });
    expect(strict['Cross-Origin-Embedder-Policy']).toBe('credentialless');
  });

  it('each header can be changed or turned off', () => {
    const cfg = { ...base, isolationHeaders: { coop: 'same-origin', corp: false, coep: 'require-corp', permissionsPolicy: 'camera=(self)' } } as PledgeConfig;
    const h = applySecurityHeaders({}, cfg);
    expect(h['Cross-Origin-Opener-Policy']).toBe('same-origin');
    expect(h['Cross-Origin-Resource-Policy']).toBeUndefined();
    expect(h['Cross-Origin-Embedder-Policy']).toBe('require-corp');
    expect(h['Permissions-Policy']).toBe('camera=(self)');
    expect(isolationDefaults({ security: 'strict', isolationHeaders: { coep: false } })['Cross-Origin-Embedder-Policy']).toBeUndefined();
    expect(isolationDefaults({ isolationHeaders: { coop: false, permissionsPolicy: false } })).not.toHaveProperty('Permissions-Policy');
  });

  it('a route that sets its own header keeps it', () => {
    const h = applySecurityHeaders({ 'cross-origin-resource-policy': 'cross-origin' }, base);
    expect(h['cross-origin-resource-policy']).toBe('cross-origin');
    expect(h['Cross-Origin-Resource-Policy']).toBeUndefined();
  });
});
