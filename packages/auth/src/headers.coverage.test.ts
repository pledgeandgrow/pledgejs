import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  generatePermissionPolicyValue,
  generatePermissionPolicy,
  generatePermissionPolicyHeaders,
  permissionPolicyMiddleware,
  getRestrictedFeatures,
  getDefaultDisabledPermissions,
  allowPermission,
} from './permissions-policy';
import {
  generateCrossOriginHeaders,
  generateCORPHeader,
  generateRouteCrossOriginHeaders,
  crossOriginMiddleware,
  corpMiddleware,
  isCrossOriginIsolated,
  enableSharedArrayBuffer,
} from './cross-origin';
import { generateCspHeader, generateCspMetaTag, DEFAULT_CSP, cspMiddleware } from './csp';
import {
  generateReferrerPolicy,
  generateReferrerPolicyHeaders,
  referrerPolicyMiddleware,
  getDefaultReferrerPolicy,
} from './referrer-policy';
import { generateTrustedTypesCSP, generateTrustedTypesCSPHeader, createViolationReporter } from './trusted-types';

describe('permissions-policy', () => {
  it('serializes each directive form', () => {
    expect(
      generatePermissionPolicyValue({
        camera: 'none',
        payment: 'self',
        fullscreen: 'src',
        autoplay: '*',
        geolocation: 'https://maps.example',
        usb: ['self', 'https://a.example'],
      }),
    ).toBe(
      'camera=(), payment=(self), fullscreen=(src), autoplay=*, geolocation=("https://maps.example"), usb=("self" "https://a.example")',
    );
  });

  it('disables sensitive features by default', () => {
    const v = generatePermissionPolicy('/');
    expect(v).toContain('camera=()');
    expect(v).toContain('microphone=()');
    expect(v).toContain('geolocation=()');
    expect(v).toContain('payment=(self)');
  });

  it('applies config defaults and per-route overrides', () => {
    const cfg = {
      defaults: { fullscreen: 'self' },
      routes: { '/video': { camera: 'self' } },
      allowAllRoutes: ['/sandbox'],
    };
    expect(generatePermissionPolicy('/', cfg)).toContain('fullscreen=(self)');
    expect(generatePermissionPolicy('/', cfg)).toContain('camera=()');
    expect(generatePermissionPolicy('/video', cfg)).toContain('camera=(self)');
    expect(generatePermissionPolicy('/sandbox', cfg)).toBe('');
    expect(generatePermissionPolicyHeaders('/sandbox', cfg)).toEqual({});
    expect(generatePermissionPolicyHeaders('/video', cfg)['Permissions-Policy']).toContain('camera=(self)');
  });

  it('middleware applies and merges headers', () => {
    const mw = permissionPolicyMiddleware();
    expect(Object.keys(mw.applyHeaders('/'))).toEqual(['Permissions-Policy']);
    const merged = mw.applyToResponse('/', { 'X-Other': '1' });
    expect(merged['X-Other']).toBe('1');
    expect(merged['Permissions-Policy']).toContain('camera=()');
    expect(mw.applyToResponse('/')['Permissions-Policy']).toBeDefined();
  });

  it('exposes copies of feature lists', () => {
    const f = getRestrictedFeatures();
    expect(f).toContain('camera');
    f.push('mutated');
    expect(getRestrictedFeatures()).not.toContain('mutated');
    const d = getDefaultDisabledPermissions();
    d.camera = '*';
    expect(getDefaultDisabledPermissions().camera).toBe('none');
  });

  it('allowPermission builds a feature map', () => {
    expect(allowPermission('camera', 'self')).toEqual({ camera: 'self' });
    expect(allowPermission('camera', ['https://a'])).toEqual({ camera: ['https://a'] });
  });
});

describe('cross-origin', () => {
  it('emits nothing unless enabled', () => {
    expect(generateCrossOriginHeaders()).toEqual({});
    expect(generateCrossOriginHeaders({ enabled: true })).toEqual({
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    });
    expect(generateCrossOriginHeaders({ enabled: true, coop: 'same-origin-allow-popups', coep: 'credentialless' })).toEqual({
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    });
  });

  it('CORP header default and override', () => {
    expect(generateCORPHeader()).toBe('same-site');
    expect(generateCORPHeader('cross-origin')).toBe('cross-origin');
  });

  it('per-route overrides can enable or disable isolation', () => {
    const cfg = { enabled: false, routes: { '/wasm': { enabled: true, coep: 'credentialless' as const } } };
    expect(generateRouteCrossOriginHeaders('/', cfg)).toEqual({});
    expect(generateRouteCrossOriginHeaders('/wasm', cfg)['Cross-Origin-Embedder-Policy']).toBe('credentialless');
    expect(isCrossOriginIsolated('/wasm', cfg)).toBe(true);
    expect(isCrossOriginIsolated('/', cfg)).toBe(false);
    expect(isCrossOriginIsolated('/')).toBe(false);

    const on = { enabled: true, routes: { '/embed': { enabled: false } } };
    expect(generateRouteCrossOriginHeaders('/embed', on)).toEqual({});
    expect(isCrossOriginIsolated('/other', on)).toBe(true);
    expect(generateRouteCrossOriginHeaders('/other')).toEqual({});
  });

  it('middleware applies and merges headers', () => {
    const mw = crossOriginMiddleware({ enabled: true });
    expect(mw.applyHeaders('/')['Cross-Origin-Opener-Policy']).toBe('same-origin');
    expect(mw.applyToResponse('/', { A: 'b' })).toMatchObject({ A: 'b', 'Cross-Origin-Embedder-Policy': 'require-corp' });
  });

  it('corpMiddleware only tags static assets', () => {
    const mw = corpMiddleware();
    expect(mw.applyHeaders()).toEqual({ 'Cross-Origin-Resource-Policy': 'same-site' });
    expect(mw.applyToAsset('/app.JS')).toEqual({ 'Cross-Origin-Resource-Policy': 'same-site' });
    expect(mw.applyToAsset('/m.wasm', { X: '1' })).toEqual({ X: '1', 'Cross-Origin-Resource-Policy': 'same-site' });
    expect(mw.applyToAsset('/api/data', { X: '1' })).toEqual({ X: '1' });
    expect(mw.applyToAsset('/page')).toEqual({});
    expect(corpMiddleware('same-origin').applyHeaders()['Cross-Origin-Resource-Policy']).toBe('same-origin');
  });

  it('enableSharedArrayBuffer', () => {
    expect(enableSharedArrayBuffer()).toEqual({
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    });
  });
});

describe('csp', () => {
  it('serializes directives, skipping empty / false values', () => {
    expect(
      generateCspHeader({
        'default-src': ["'self'"],
        'img-src': [],
        'upgrade-insecure-requests': false,
        'report-uri': '/csp-report',
      }),
    ).toBe("default-src 'self'; report-uri /csp-report");
    expect(generateCspHeader({ 'upgrade-insecure-requests': true })).toBe('upgrade-insecure-requests');
    expect(generateCspHeader({ 'report-uri': undefined })).toBe('');
  });

  it('escapes quotes in the meta tag', () => {
    const tag = generateCspMetaTag({ 'script-src': ['"x"'] });
    expect(tag).toBe('<meta http-equiv="Content-Security-Policy" content="script-src &quot;x&quot;">');
  });

  it('middleware merges custom directives over defaults and pushes header', () => {
    const mw = cspMiddleware({ 'object-src': ["'self'"] });
    expect(mw.name).toBe('pledgestack-csp');
    expect(mw.getHeader()).toContain("object-src 'self'");
    expect(mw.getHeader()).toContain("frame-ancestors 'none'");
    const onRequest = vi.fn();
    mw.configureServer({ onRequest });
    expect(onRequest).toHaveBeenCalledWith({ 'Content-Security-Policy': mw.getHeader() });
    expect(() => mw.configureServer({})).not.toThrow();
    expect(cspMiddleware().getHeader()).toBe(generateCspHeader(DEFAULT_CSP));
  });
});

describe('referrer-policy', () => {
  it('defaults to no-referrer with config and route overrides', () => {
    expect(getDefaultReferrerPolicy()).toBe('no-referrer');
    expect(generateReferrerPolicy('/')).toBe('no-referrer');
    const cfg = { default: 'strict-origin' as const, routes: { '/share': 'origin' as const } };
    expect(generateReferrerPolicy('/', cfg)).toBe('strict-origin');
    expect(generateReferrerPolicy('/share', cfg)).toBe('origin');
    expect(generateReferrerPolicyHeaders('/share', cfg)).toEqual({ 'Referrer-Policy': 'origin' });
    const mw = referrerPolicyMiddleware(cfg);
    expect(mw.applyHeaders('/')).toEqual({ 'Referrer-Policy': 'strict-origin' });
    expect(mw.applyToResponse('/share', { A: '1' })).toEqual({ A: '1', 'Referrer-Policy': 'origin' });
    expect(referrerPolicyMiddleware().applyToResponse('/')).toEqual({ 'Referrer-Policy': 'no-referrer' });
  });
});

describe('trusted-types CSP generation', () => {
  it('generates the directive with policy names', () => {
    expect(generateTrustedTypesCSP()).toBe("trusted-types pledge; require-trusted-types-for 'script'");
    expect(generateTrustedTypesCSP({ policyName: 'app' })).toBe("trusted-types app; require-trusted-types-for 'script'");
    expect(generateTrustedTypesCSP({ allowedPolicies: ['a', 'b'], reportOnly: true })).toBe(
      "trusted-types a b; require-trusted-types-for 'script'",
    );
  });

  it('appends to an existing CSP unless trusted-types is already present', () => {
    expect(generateTrustedTypesCSPHeader("default-src 'self'")).toBe(
      "default-src 'self'; trusted-types pledge; require-trusted-types-for 'script'",
    );
    expect(generateTrustedTypesCSPHeader('trusted-types x')).toBe('trusted-types x');
  });
});

describe('trusted-types violation reporter', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('normalizes events, invokes callback and beacons to the endpoint', () => {
    const sendBeacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { sendBeacon });
    const onViolation = vi.fn();
    const report = createViolationReporter('/tt-report', onViolation);
    report({ url: 'https://x', lineNumber: 3, sample: 'eval', policy: 'p', blockedURI: 'b', columnNumber: 7 });
    expect(onViolation).toHaveBeenCalledTimes(1);
    const v = onViolation.mock.calls[0][0];
    expect(v).toMatchObject({
      type: 'trusted-types-violation',
      url: 'https://x',
      lineNumber: 3,
      columnNumber: 7,
      sample: 'eval',
      policy: 'p',
      blockedURI: 'b',
    });
    expect(sendBeacon).toHaveBeenCalledWith('/tt-report', JSON.stringify(v));
  });

  it('fills defaults and skips the beacon without an endpoint', () => {
    const sendBeacon = vi.fn();
    vi.stubGlobal('navigator', { sendBeacon });
    const onViolation = vi.fn();
    createViolationReporter(undefined, onViolation)({ type: 'custom' });
    expect(onViolation.mock.calls[0][0]).toMatchObject({ type: 'custom', url: '', lineNumber: 0, sample: '' });
    expect(sendBeacon).not.toHaveBeenCalled();
    expect(() => createViolationReporter('/r')({})).not.toThrow();
  });
});
