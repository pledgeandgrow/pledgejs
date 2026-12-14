import { describe, it, expect } from 'vitest';
// Static import: jsdom's first load is slow under v8 coverage instrumentation;
// loading it at collection time keeps it outside the per-test timeout (ROADMAP goal 2).
import { JSDOM } from 'jsdom';
import { classifyNavigation, sanitizeNavigationMarkup } from './navigation';
import { WebVitalsMonitor } from './web-vitals';

/**
 * SECURITY-100 Section F — client runtime & browser surface.
 * 52: router DOM sinks · 53: action fetch hardening · 54: telemetry scrub ·
 * 56: navigate() scheme validation · 58: prod error-boundary gating.
 * (55/57/59/60 are audit goals — see SECURITY-100.md notes.)
 */

describe('F-56: navigate() rejects dangerous schemes at the boundary', () => {
  const origin = 'https://app.example';
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'vbscript:msgbox(1)',
    'JaVaScRiPt:alert(1)',
  ]) {
    it(`marks ${bad.split(':')[0]}: unsafe`, () => {
      const t = classifyNavigation(bad, origin);
      expect(t.safe).toBe(false);
    });
  }

  it('keeps http(s) and same-origin relative paths safe', () => {
    expect(classifyNavigation('/dashboard', origin).safe).toBe(true);
    expect(classifyNavigation('https://app.example/x?y=1', origin).safe).toBe(true);
    const ext = classifyNavigation('https://evil.example/x', origin);
    expect(ext.safe).toBe(true);
    expect(ext.external).toBe(true);
  });
});

describe('F-54: web-vitals route scrub', () => {
  it('strips query/hash/user-supplied URL junk from reported routes', () => {
    const monitor = new WebVitalsMonitor({
      endpoint: '/api/vitals',
      // A careless caller reporting the full URL — the scrub still wins.
      getRoute: () => '/checkout?token=secret123&ref=evil#frag',
    });
    const route = (monitor as unknown as { scrubbedRoute(): string }).scrubbedRoute();
    expect(route).toBe('/checkout');
    expect(route).not.toContain('secret123');
  });
});

describe('F-58: error overlay is a prod no-op', () => {
  it('initErrorOverlay adds no listeners under NODE_ENV=production', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const { initErrorOverlay } = await import('./error-overlay');
      // No window in node — but the prod guard must run before the window check
      // even when a fake window exists.
      const listeners: string[] = [];
      const fakeWindow = {
        addEventListener: (t: string) => listeners.push(t),
      };
      (globalThis as Record<string, unknown>).window = fakeWindow;
      initErrorOverlay();
      expect(listeners.length).toBe(0);
      delete (globalThis as Record<string, unknown>).window;
    } finally {
      process.env.NODE_ENV = prev;
    }
  });
});

describe('F-54: web-vitals route values are scrubbed of query/hash', () => {
  it('strips query and fragment from caller-provided routes', () => {
    const monitor = new WebVitalsMonitor({
      endpoint: '/__vitals',
      getRoute: () => '/account?token=leak&ssn=1#frag',
    });
    const scrub = (monitor as unknown as { scrubbedRoute(): string }).scrubbedRoute.bind(monitor);
    expect(scrub()).toBe('/account');
  });

  it('handles bare paths, full URLs, and undefined getRoute', () => {
    const bare = new WebVitalsMonitor({ endpoint: '/v', getRoute: () => '/about' });
    expect((bare as unknown as { scrubbedRoute(): string }).scrubbedRoute()).toBe('/about');
    const urlRoute = new WebVitalsMonitor({
      endpoint: '/v',
      getRoute: () => 'https://evil.example/path?x=1#y',
    });
    // Not a parse — split-based: anything before the first ?/# survives.
    expect((urlRoute as unknown as { scrubbedRoute(): string }).scrubbedRoute()).toBe('https://evil.example/path');
    const none = new WebVitalsMonitor({ endpoint: '/v' });
    expect((none as unknown as { scrubbedRoute(): string | undefined }).scrubbedRoute()).toBeUndefined();
  });
});

describe('F-52: navigation markup is sanitized before DOM injection', () => {
  it('strips scriptable residue from a hostile fetched document', async () => {
    const hostile = `<div id="__pledge_root__">
      <p onclick="steal()">hi</p>
      <img src="x" onerror="steal()">
      <a href="javascript:alert(1)">x</a>
      <a href="vbscript:evil">y</a>
      <a href="data:text/html;base64,PHNjcmlwdD4=">z</a>
      <iframe srcdoc="<script>evil()</script>"></iframe>
      <object data="x"></object>
      <embed src="x">
      <form action="https://evil.example"></form>
      <svg><script>alert(1)</script></svg>
      <link rel="preload" href="https://evil.example">
      <meta http-equiv="refresh" content="0;url=javascript:alert(1)">
      <base href="https://evil.example/">
      <template><script>alert(1)</script></template>
      <img srcset="javascript:alert(1) 1x, https://ok.example/a.png 2x">
      <img id="ok-img" src="data:image/png;base64,AAAA">
      <a href="data:image/png;base64,AAAA">href-data-stripped</a>
    </div>`;
    const doc = new JSDOM(hostile).window.document;
    const root = doc.getElementById('__pledge_root__')!;
    const out = sanitizeNavigationMarkup(root);
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toMatch(/on(?:click|error)=/i);
    expect(out).not.toMatch(/javascript:|vbscript:/i);
    expect(out).not.toMatch(/srcdoc/i);
    expect(out).not.toMatch(/<(?:iframe|object|embed|link|meta|base|template)\b/i);
    expect(out).not.toMatch(/data:text\/html/i);
    // Benign content and safe data: media URLs in src survive; data: in
    // href (a navigation context) does not.
    expect(out).toContain('<p>hi</p>');
    expect(out).toContain('id="ok-img" src="data:image/png');
    expect(out).not.toMatch(/href="data:/i);
  });
});
