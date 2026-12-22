import { randomBase64 } from './render-security';
import { describe, it, expect } from 'vitest';
import {
  generateCspNonce,
  scriptSecurityAttrs,
  applyScriptSecurity,
  escapeJsonForScript,
  scriptSafeStringLiteral,
  findExternalAssetsWithoutIntegrity,
} from './render-security';

describe('generateCspNonce', () => {
  it('produces base64 nonces of 128 bits', () => {
    const nonce = generateCspNonce();
    expect(nonce).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(Buffer.from(nonce, 'base64')).toHaveLength(16);
  });

  it('is unique per call', () => {
    expect(generateCspNonce()).not.toBe(generateCspNonce());
  });
});

describe('scriptSecurityAttrs', () => {
  it('stamps nonce and integrity', () => {
    const attrs = scriptSecurityAttrs(
      { cspNonce: 'abc123', assetIntegrity: { '/x.js': 'sha384-zzz' } },
      '/x.js',
    );
    expect(attrs).toBe(' nonce="abc123" integrity="sha384-zzz"');
  });

  it('returns empty string without security', () => {
    expect(scriptSecurityAttrs(undefined, '/x.js')).toBe('');
  });
});

describe('applyScriptSecurity', () => {
  const sec = { cspNonce: 'N0NCE', assetIntegrity: { '/__pledge__/client.js': 'sha384-AAA', '/__pledge__/client.css': 'sha384-CSS' } };

  it('stamps nonce on framework JSON bootstrap scripts', () => {
    const out = applyScriptSecurity('<script>window.__PLEDGE_ROUTE__={"path":"/"}</script>', sec);
    expect(out).toBe('<script nonce="N0NCE">window.__PLEDGE_ROUTE__={"path":"/"}</script>');
    const env = applyScriptSecurity('<script>window.__PLEDGE_ENV__ = {"A":"1"};</script>', sec);
    expect(env).toContain('nonce="N0NCE"');
  });

  it('does NOT stamp user/plugin/injected inline scripts', () => {
    for (const html of [
      '<script>window.x=1</script>',
      '<script>alert(document.cookie)</script>',
      '<script>window.__PLEDGE_ROUTE__={"a":1};alert(1)</script>',
      '<script>window.__PLEDGE_ROUTE__=alert(1)</script>',
      '<script type="module">import("/evil.js")</script>',
    ]) {
      expect(applyScriptSecurity(html, sec)).toBe(html);
    }
  });

  it('does NOT stamp third-party or unregistered script srcs', () => {
    for (const html of [
      '<script src="https://evil.example/x.js"></script>',
      '<script src="/uploads/x.js"></script>',
    ]) {
      expect(applyScriptSecurity(html, sec)).toBe(html);
    }
  });

  it('stamps nonce + integrity on module scripts with src', () => {
    const out = applyScriptSecurity('<script type="module" src="/__pledge__/client.js"></script>', sec);
    expect(out).toContain('nonce="N0NCE"');
    expect(out).toContain('integrity="sha384-AAA"');
  });

  it('leaves JSON data blocks untouched', () => {
    const html = '<script id="m" type="application/json">{"a":1}</script>';
    expect(applyScriptSecurity(html, sec)).toBe(html);
  });

  it('leaves ld+json blocks untouched', () => {
    const html = '<script type="application/ld+json">{"@type":"x"}</script>';
    expect(applyScriptSecurity(html, sec)).toBe(html);
  });

  it('does not double-stamp an existing nonce', () => {
    const html = '<script nonce="existing">x()</script>';
    expect(applyScriptSecurity(html, sec)).toBe(html);
  });

  it('stamps integrity on framework stylesheet links', () => {
    const out = applyScriptSecurity('<link rel="stylesheet" href="/__pledge__/client.css" />', sec);
    expect(out).toContain('integrity="sha384-CSS"');
  });

  it('leaves unknown links alone', () => {
    const html = '<link rel="icon" href="/favicon.ico" />';
    expect(applyScriptSecurity(html, sec)).toBe(html);
  });

  it('is a no-op without security context', () => {
    const html = '<script>x()</script>';
    expect(applyScriptSecurity(html, undefined)).toBe(html);
    expect(applyScriptSecurity(html, {})).toBe(html);
  });

  describe('strict mode (security.strict)', () => {
    const strictSec = { ...sec, strict: true };

    it('throws on inline executable scripts it cannot prove framework-owned', () => {
      for (const html of [
        '<script>window.x=1</script>',
        '<script>alert(document.cookie)</script>',
        '<script type="module">import("/x.js")</script>',
        // Bootstrap-impersonation attempts stay refused under strict.
        '<script>window.__PLEDGE_ROUTE__=alert(1)</script>',
        '<script>window.__PLEDGE_ROUTE__={"a":1};alert(1)</script>',
      ]) {
        expect(() => applyScriptSecurity(html, strictSec)).toThrow(/strict/);
      }
    });

    it('still stamps + passes framework JSON bootstrap assignments', () => {
      const html = '<script>window.__PLEDGE_ROUTE__={"path":"/"}</script>';
      expect(applyScriptSecurity(html, strictSec)).toContain('nonce="N0NCE"');
      const env = '<script>window.__PLEDGE_ENV__ = {"A":"1"};</script>';
      expect(applyScriptSecurity(env, strictSec)).toContain('nonce="N0NCE"');
    });

    it('does not throw on inert JSON data blocks', () => {
      for (const html of [
        '<script id="m" type="application/json">{"a":"<b>"}</script>',
        '<script type="application/ld+json">{"@type":"x"}</script>',
      ]) {
        expect(() => applyScriptSecurity(html, strictSec)).not.toThrow();
      }
    });

    it('does not throw on scripts that already carry a nonce or a src', () => {
      expect(() =>
        applyScriptSecurity('<script nonce="abc">x()</script>', strictSec),
      ).not.toThrow();
      expect(() =>
        applyScriptSecurity('<script src="/unregistered.js"></script>', strictSec),
      ).not.toThrow();
    });

    it('does not throw when strict is set without nonce (SRI/ISR pages)', () => {
      const isrSec = { assetIntegrity: { '/x.js': 'sha384-y' }, strict: true };
      const html = '<script type="module" src="/x.js"></script>';
      expect(() => applyScriptSecurity(html, isrSec)).not.toThrow();
      expect(applyScriptSecurity(html, isrSec)).toContain('integrity="sha384-y"');
    });
  });
});

describe('scriptSafeStringLiteral', () => {
  // Shared adversarial corpus — every inline <script> embed must survive these.
  const corpus = [
    '</script><script>alert(1)</script>',
    '<!--<script>alert(1)</script>-->',
    '" onload="alert(1)',
    "';alert('x",
    'a&b"c\'d<e>f',
    'https://cdn.example.com/x.js?y=1//z',
    '/*comment*/ //line',
    'line1\nline2\ttab',
  ];

  it('emits a quoted JS literal that cannot terminate a <script> tag', () => {
    for (const s of corpus) {
      const lit = scriptSafeStringLiteral(s);
      expect(lit).not.toContain('</script');
      expect(lit).not.toContain('<!--');
      expect(lit.startsWith('"') && lit.endsWith('"')).toBe(true);
      // And it still decodes to the identical string.
      expect(JSON.parse(lit)).toBe(s);
    }
  });

  it('produces parseable JSON when embedded inside a JSON payload', () => {
    const payload = escapeJsonForScript(JSON.stringify({ t: corpus[0] }));
    expect(payload).not.toContain('</script');
    expect(JSON.parse(payload)).toEqual({ t: corpus[0] });
  });
});

describe('escapeJsonForScript', () => {
  it('prevents </script> breakout', () => {
    const json = JSON.stringify({ x: '</script><script>alert(1)</script>' });
    const escaped = escapeJsonForScript(json);
    expect(escaped).not.toContain('</script>');
    expect(escaped).not.toContain('<script>');
    // Still valid JSON that parses to the original value
    expect(JSON.parse(escaped)).toEqual({ x: '</script><script>alert(1)</script>' });
  });
});

describe('findExternalAssetsWithoutIntegrity', () => {
  it('flags cross-origin scripts and links without integrity', () => {
    const html = [
      '<script src="https://cdn.example.com/lib.js"></script>',
      '<link rel="stylesheet" href="https://fonts.example.com/x.css" />',
    ].join('');
    expect(findExternalAssetsWithoutIntegrity(html)).toEqual([
      'https://cdn.example.com/lib.js',
      'https://fonts.example.com/x.css',
    ]);
  });

  it('ignores same-origin and integrity-bearing assets', () => {
    const html = [
      '<script src="/__pledge__/client.js"></script>',
      '<script src="https://cdn.example.com/lib.js" integrity="sha384-x"></script>',
      '<link href="https://cdn.example.com/x.css" integrity="sha384-y" />',
    ].join('');
    expect(findExternalAssetsWithoutIntegrity(html)).toEqual([]);
  });
});

describe('SECURITY-100 #78: CSP/SRI stamping composes with build-time SRI', () => {
  const security = {
    cspNonce: 'n0nce',
    assetIntegrity: {
      '/__pledge__/client.js': 'sha384-runtime',
      '/__pledge__/client.css': 'sha384-css',
    },
  };
  const doc =
    '<link rel="stylesheet" href="/__pledge__/client.css" />' +
    '<script>window.__PLEDGE_ROUTE__={"path":"/"}</script>' +
    '<script type="module" src="/__pledge__/client.js"></script>';

  it('is idempotent — a second pass changes nothing', () => {
    const once = applyScriptSecurity(doc, security);
    expect(applyScriptSecurity(once, security)).toBe(once);
    expect(once.match(/nonce=/g)).toHaveLength(2);
    expect(once.match(/integrity=/g)).toHaveLength(2);
  });

  it('keeps a pre-existing (bundler-injected) integrity and only adds the nonce', () => {
    const prestamped =
      '<script type="module" integrity="sha384-buildtime" src="/__pledge__/client.js"></script>' +
      '<link integrity="sha384-buildcss" rel="stylesheet" href="/__pledge__/client.css" />';
    const out = applyScriptSecurity(prestamped, security);
    expect(out.match(/integrity=/g)).toHaveLength(2);
    expect(out).toContain('integrity="sha384-buildtime"');
    expect(out).toContain('integrity="sha384-buildcss"');
    expect(out).not.toContain('sha384-runtime');
    expect(out).not.toContain('sha384-css"');
    expect(out).toContain('nonce="n0nce"');
  });

  it('keeps a pre-existing nonce rather than stacking a second one', () => {
    const prestamped = '<script nonce="other" type="module" src="/__pledge__/client.js"></script>';
    const out = applyScriptSecurity(prestamped, security);
    expect(out.match(/nonce=/g)).toHaveLength(1);
  });
});

describe('randomBase64', () => {
  it('never hands out the same bytes twice, across refills and mixed sizes', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const size = i % 2 ? 16 : 24;
      const text = randomBase64(size);
      expect(atob(text)).toHaveLength(size);
      expect(atob(text)).not.toMatch(/^\0+$/);
      seen.add(text);
    }
    expect(seen.size).toBe(2000);
  });

  it('refuses sizes it cannot serve', () => {
    for (const size of [0, -1, 65, 1.5, NaN]) expect(() => randomBase64(size)).toThrow(RangeError);
  });
});
