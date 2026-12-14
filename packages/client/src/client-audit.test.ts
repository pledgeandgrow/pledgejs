// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * SECURITY-100 Section A/F — client DOM sinks and browser-surface
 * invariants: error overlay (8), dev toolbar (9), service worker (57),
 * postMessage (59), browser storage (60).
 */

const packagesDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..') + '/';
const clientSrc = join(packagesDir, 'client', 'src');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) out.push(...sourceFiles(p));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(p);
    }
  }
  return out;
}

const rel = (f: string) => f.slice(packagesDir.length).replace(/\\/g, '/');
const HOSTILE = '<img src=x onerror="globalThis.__pwned=1"><script>globalThis.__pwned=1</script>';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('SECURITY-100 #8: error overlay renders untrusted error text inertly', () => {
  it('hostile message/stack/filename land as text, never as markup', async () => {
    const { initErrorOverlay } = await import('./error-overlay');
    initErrorOverlay();
    window.dispatchEvent(
      new CustomEvent('pledgestack:hmr-error', {
        detail: { message: HOSTILE, stack: HOSTILE, filename: HOSTILE, lineno: 1, colno: 2 },
      }),
    );
    const overlay = document.getElementById('__pledge_error_overlay__');
    expect(overlay).not.toBeNull();
    expect(overlay!.querySelector('img, script')).toBeNull();
    expect(overlay!.textContent).toContain('<img src=x');
  });

  it('the overlay writes no HTML sink at all (clears via clearChildren)', () => {
    const src = readFileSync(join(clientSrc, 'error-overlay.ts'), 'utf-8');
    const writes = src.match(/\.innerHTML\s*=[^=][^;]*/g) ?? [];
    expect(writes).toEqual([]);
    expect(src).toContain('clearChildren(overlayEl)');
    expect(src).not.toMatch(/insertAdjacentHTML|outerHTML\s*=|document\.write/);
  });
});

describe('SECURITY-100 #9: dev toolbar escapes every interpolation', () => {
  it('URL-derived params, cache keys/tags and version cannot inject markup', async () => {
    const { initDevToolbar } = await import('./dev-toolbar');
    initDevToolbar({
      route: { pattern: HOSTILE, mode: HOSTILE, params: { slug: HOSTILE } },
      pledges: [{ id: '1', name: HOSTILE, strategy: HOSTILE, hydrated: false }],
      cache: [{ key: HOSTILE, tags: [HOSTILE, 'a'], revalidate: null, createdAt: 0 }],
      version: HOSTILE,
    });
    const toolbar = document.getElementById('__pledge_dev_toolbar__');
    expect(toolbar).not.toBeNull();
    expect(toolbar!.querySelector('img, script')).toBeNull();
    // The params JSON shows up as text — escaped, not dropped.
    expect(toolbar!.textContent).toContain('"slug"');
    expect(toolbar!.textContent).toContain('<img src=x');
    expect((globalThis as Record<string, unknown>).__pwned).toBeUndefined();
  });

  it('every ${...} interpolation in the toolbar template goes through escapeHtml', () => {
    const src = readFileSync(join(clientSrc, 'dev-toolbar.ts'), 'utf-8');
    const interpolations = src.match(/\$\{[^}]*\}/g) ?? [];
    expect(interpolations.length).toBeGreaterThan(5);
    const unescaped = interpolations.filter((s) => !s.startsWith('${escapeHtml('));
    // Remaining interpolations: boolean-selected literals, numeric counts,
    // and row fragments that were themselves built from escaped values.
    expect(unescaped.sort()).toEqual([
      '${cacheRows}',
      '${data.cache.length}',
      '${data.pledges.length}',
      "${p.hydrated ? '#10b981' : '#6b7280'}",
      "${p.hydrated ? 'hydrated' : 'pending'}",
      '${pledgeRows}',
    ]);
  });
});

describe('SECURITY-100 #57: the framework registers no service worker', () => {
  it('serviceWorker.register appears only in the opt-in registerServiceWorker helper', () => {
    const callers: string[] = [];
    for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      let files: string[] = [];
      try {
        files = sourceFiles(join(packagesDir, pkg.name, 'src'));
      } catch {
        continue;
      }
      for (const f of files) {
        if (/serviceWorker\s*\.\s*register\s*\(/.test(readFileSync(f, 'utf-8'))) callers.push(rel(f));
      }
    }
    expect(callers).toEqual(['client/src/offline-hooks.ts']);
  });

  it('no framework source invokes registerServiceWorker itself (apps opt in)', () => {
    const invokers: string[] = [];
    for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      let files: string[] = [];
      try {
        files = sourceFiles(join(packagesDir, pkg.name, 'src'));
      } catch {
        continue;
      }
      for (const f of files) {
        const src = readFileSync(f, 'utf-8')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/^\s*\/\/.*$/gm, '');
        const calls = src.match(/\bregisterServiceWorker\s*\(/g) ?? [];
        const decls = src.match(/function\s+registerServiceWorker\s*\(/g) ?? [];
        if (calls.length > decls.length) invokers.push(rel(f));
      }
    }
    expect(invokers).toEqual([]);
  });
});

describe('SECURITY-100 #59: postMessage discipline', () => {
  it('shipped client code never uses window/parent/opener/top postMessage', () => {
    const offenders = sourceFiles(clientSrc).filter((f) =>
      /\b(window|parent|opener|top|self)\s*\.\s*postMessage\s*\(/.test(readFileSync(f, 'utf-8')),
    );
    expect(offenders.map(rel)).toEqual([]);
  });

  it('every "message" listener is on a same-origin channel (service worker), never window', () => {
    for (const f of sourceFiles(clientSrc)) {
      const src = readFileSync(f, 'utf-8');
      for (const m of src.matchAll(/([\w.]+)\s*\.\s*addEventListener\(\s*['"]message['"]/g)) {
        expect(`${rel(f)}: ${m[1]}`).toBe(`${rel(f)}: navigator.serviceWorker`);
      }
      expect(src).not.toMatch(/\b(window|self)\s*\.\s*onmessage\s*=/);
    }
  });
});

describe('SECURITY-100 #60: framework code never touches Web Storage', () => {
  it('no client/ or auth/ source reads or writes localStorage/sessionStorage', () => {
    const offenders = [
      ...sourceFiles(clientSrc),
      ...sourceFiles(join(packagesDir, 'auth', 'src')),
    ].filter((f) => /\b(localStorage|sessionStorage)\b/.test(readFileSync(f, 'utf-8')));
    expect(offenders.map(rel)).toEqual([]);
  });
});
