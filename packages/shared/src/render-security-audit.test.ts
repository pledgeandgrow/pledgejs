import { describe, it, expect } from 'vitest';
import { applyScriptSecurity } from './render-security';

/** 2026-12-17 audit: injected markup must not borrow the CSP nonce. */
describe('applyScriptSecurity: attribute parsing', () => {
  const sec = { cspNonce: 'N0NCE' };
  const stamped = (html: string) => applyScriptSecurity(html, sec).includes('nonce="N0NCE"');

  it('stamps real framework assets', () => {
    expect(stamped('<script type="module" src="/__pledge__/client.ab12.js"></script>')).toBe(true);
    expect(stamped('<script src="/__pledge__/client/route-orders.js?v=1"></script>')).toBe(true);
  });

  it('ignores a src= hidden inside another attribute value', () => {
    expect(stamped(`<script data-x='src="/__pledge__/a"' src="https://evil.example/x.js"></script>`)).toBe(false);
    expect(stamped(`<script data-x='src="/__pledge__/a"'>alert(1)</script>`)).toBe(false);
  });

  it('refuses paths that leave /__pledge__/', () => {
    for (const src of [
      '/__pledge__/../uploads/x.js',
      '/__pledge__/client/../../x.js',
      '/__pledge__/%2e%2e/x.js',
      '/__pledge__/\\..\\x.js',
      '/__pledge__//evil.example/x.js',
    ]) {
      expect(stamped(`<script src="${src}"></script>`), src).toBe(false);
    }
  });

  it('refuses a repeated src', () => {
    expect(stamped('<script src="/__pledge__/a.js" src="https://evil.example/x.js"></script>')).toBe(false);
  });
});
