// @vitest-environment jsdom
/**
 * ROADMAP-2 goals 118 and 119: the `pledge dev` overlay renders every
 * diagnostic family, build errors (pushed or thrown by a failed transform),
 * server errors and action errors, each with its location, code frame and
 * docs link. The browser e2e (scripts/dev-e2e-checks.mjs, run by
 * e2e-smoke.mjs) proves the same against pledgepack's dev server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  codeFrame,
  devErrorPayload,
  devErrorScriptTag,
  devOverlayDocsUrl,
  devOverlayModuleSource,
  diagnosticFamily,
  installDevOverlay,
} from './dev-overlay';

const FAMILIES: Array<[string, string]> = [
  ['PP-CAP-001', 'Capability'],
  ['PP-SEC-002', 'Secret'],
  ['PP-SEC-003', 'Secret'],
  ['PP-BND-001', 'Boundary'],
  ['PP-BND-002', 'Boundary'],
  ['PP-BUD-001', 'Budget'],
  ['PP-CSP-001', 'CSP'],
  ['PP-POL-001', 'Policy'],
  ['PP-INT-001', 'Integrity'],
  ['PP-ENT-001', 'Entry'],
];

const sections = () => [...document.querySelectorAll('#__pledge_dev_overlay__ section')];
const emit = (type: string, detail: unknown) => window.dispatchEvent(new CustomEvent(type, { detail }));

describe('dev overlay (installDevOverlay)', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    document.getElementById('__pledge_dev_error__')?.remove();
  });

  it('renders each diagnostic family with its location, frame and docs link', () => {
    const overlay = installDevOverlay(window);
    emit('pledge:diagnostics', {
      type: 'pledge:diagnostics',
      schema_version: 2,
      diagnostics: FAMILIES.map(([code], i) => ({
        code,
        docs: code,
        severity: i === 5 ? 'warning' : 'error',
        message: `${code} message`,
        file: `app/f${i}.tsx`,
        line: i + 1,
        column: 3,
        frame: `> ${i + 1} | bad()`,
      })),
    });
    const items = sections();
    expect(items).toHaveLength(FAMILIES.length);
    FAMILIES.forEach(([code, family], i) => {
      const s = items[i];
      expect(s.getAttribute('data-pledge-kind')).toBe('diagnostic');
      expect(s.getAttribute('data-pledge-code')).toBe(code);
      expect(s.textContent).toContain(`${family} · ${code}`);
      expect(s.querySelector('[data-pledge-location]')?.textContent).toBe(`app/f${i}.tsx:${i + 1}:3`);
      expect(s.querySelector('[data-pledge-frame]')?.textContent).toBe(`> ${i + 1} | bad()`);
      expect(s.querySelector('a[data-pledge-docs]')?.getAttribute('href')).toBe(devOverlayDocsUrl(code));
      expect(s.querySelector('a[data-pledge-docs]')?.getAttribute('rel')).toBe('noopener noreferrer');
    });
    expect(document.querySelector('#__pledge_dev_overlay__ strong')?.textContent).toBe('PledgeStack: 9 error(s), 1 warning(s)');
    expect(overlay.items()).toHaveLength(FAMILIES.length);
    // An empty document (violation fixed) removes the overlay.
    emit('pledge:diagnostics', { diagnostics: [] });
    expect(document.getElementById('__pledge_dev_overlay__')).toBeNull();
  });

  it('ignores diagnostics about pledgejs transform caches', () => {
    installDevOverlay(window);
    emit('pledge:diagnostics', { diagnostics: [{ code: 'PP-CAP-001', severity: 'error', message: 'eval', module: 'app/.pledge-cache/page.1.js' }] });
    expect(document.getElementById('__pledge_dev_overlay__')).toBeNull();
  });

  it('shows a pushed build error (pledge:error) and clears it on the next update', () => {
    installDevOverlay(window);
    document.body.appendChild(Object.assign(document.createElement('div'), { id: '__pledge_error_overlay' }));
    emit('pledge:error', { type: 'pledge:error', message: 'Unexpected token', file: 'app/x.tsx', line: 4, column: 2, frame: '> 4 | <div>>' });
    const [s] = sections();
    expect(s.getAttribute('data-pledge-kind')).toBe('build');
    expect(s.querySelector('[data-pledge-location]')?.textContent).toBe('app/x.tsx:4:2');
    expect(s.querySelector('a')?.getAttribute('href')).toBe(devOverlayDocsUrl('build-errors'));
    // pledgepack's own overlay for the same error is removed: one overlay.
    expect(document.getElementById('__pledge_error_overlay')).toBeNull();
    emit('pledge:update', { kind: 'refresh', modules: ['app/x.tsx'] });
    expect(document.getElementById('__pledge_dev_overlay__')).toBeNull();
  });

  it('turns a thrown pledgepack transform error into a build error with its frame', () => {
    installDevOverlay(window);
    const message = "Uncaught Error: Transform error: error: Unexpected token. Did you mean `{'>'}`?\n  --> app/components/Counter.tsx:7:10\n  |\n7 |     <div>>>\n  |          ^";
    window.dispatchEvent(new ErrorEvent('error', { message }));
    const [s] = sections();
    expect(s.getAttribute('data-pledge-kind')).toBe('build');
    expect(s.querySelector('[data-pledge-location]')?.textContent).toBe('app/components/Counter.tsx:7:10');
    expect(s.querySelector('[data-pledge-frame]')?.textContent).toContain('7 |     <div>>>');
  });

  it('reads the server error embedded in a dev 500 page', () => {
    const payload = { message: 'TypeError: boom', file: 'app/boom/page.tsx', line: 3, column: 27, frame: '> 3 | data.items!.map' };
    document.body.insertAdjacentHTML('beforeend', devErrorScriptTag(payload));
    installDevOverlay(window);
    const [s] = sections();
    expect(s.getAttribute('data-pledge-kind')).toBe('server');
    expect(s.querySelector('[data-pledge-location]')?.textContent).toBe('app/boom/page.tsx:3:27');
    expect(s.querySelector('a')?.getAttribute('href')).toBe(devOverlayDocsUrl('server-errors'));
  });

  it('after an edit, reloads a failed page only once the server renders it again', async () => {
    document.body.insertAdjacentHTML('beforeend', devErrorScriptTag({ kind: 'build', message: 'Unexpected token', file: 'app/components/Counter.tsx', line: 7 }));
    // The dev SSR may still serve the old 500 when pledgepack's update arrives.
    const statuses = [500, 500, 200];
    const fetches: string[] = [];
    let reloads = 0;
    const fakeLocation = { href: 'http://127.0.0.1:3000/', reload: () => void reloads++ };
    const fakeFetch = async (url: string) => {
      fetches.push(url);
      return { status: statuses.shift() ?? 200 } as Response;
    };
    // Its own event target: overlays installed on the real window by earlier
    // tests must not see these updates (one showing a server error would start
    // its own retry loop against the real fetch and outlive this file).
    const bus = new EventTarget();
    const win = new Proxy(window, {
      get(target, key) {
        if (key === 'addEventListener' || key === 'removeEventListener' || key === 'dispatchEvent') return bus[key].bind(bus);
        if (key === 'location') return fakeLocation;
        if (key === 'fetch') return fakeFetch;
        if (key === 'setTimeout') return (fn: () => void) => setTimeout(fn, 0);
        const v = Reflect.get(target, key) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    }) as Window & typeof globalThis;
    installDevOverlay(win);
    expect(sections()[0].getAttribute('data-pledge-kind')).toBe('build');
    bus.dispatchEvent(new CustomEvent('pledge:update', { detail: { kind: 'refresh', modules: ['app/components/Counter.tsx'] } }));
    bus.dispatchEvent(new CustomEvent('pledge:hmr-success', { detail: null }));
    await vi.waitFor(() => expect(reloads).toBe(1), { timeout: 3000, interval: 5 });
    await new Promise((r) => setTimeout(r, 50)); // and nothing more after it
    expect(fetches).toEqual(['http://127.0.0.1:3000/', 'http://127.0.0.1:3000/', 'http://127.0.0.1:3000/']);
    expect(reloads).toBe(1);
  });

  it('shows an action error with its server-side location', () => {
    installDevOverlay(window);
    emit('pledge:action-error', { message: 'Error: refund failed', file: 'app/actions.ts', line: 9, column: 11, frame: '> 9 | throw new Error()' });
    const [s] = sections();
    expect(s.getAttribute('data-pledge-kind')).toBe('action');
    expect(s.querySelector('[data-pledge-location]')?.textContent).toBe('app/actions.ts:9:11');
    expect(s.querySelector('a')?.getAttribute('href')).toBe(devOverlayDocsUrl('action-errors'));
  });

  it('can be closed', () => {
    installDevOverlay(window);
    emit('pledge:action-error', { message: 'x' });
    (document.querySelector('#__pledge_dev_overlay__ button') as HTMLButtonElement).click();
    expect(document.getElementById('__pledge_dev_overlay__')).toBeNull();
  });

  it('is served as a self-contained script that installs the overlay', () => {
    const src = devOverlayModuleSource();
    expect(src).not.toMatch(/\bimport\b|\brequire\(/);
    // eslint-disable-next-line pledge/no-new-func -- SAFETY: evaluating our own generated dev script in a test DOM
    new Function(src)();
    emit('pledge:error', { message: 'from served script' });
    expect(document.querySelector('#__pledge_dev_overlay__ [data-pledge-kind="build"]')?.textContent).toContain('from served script');
  });

  it('maps codes to families and docs anchors', () => {
    for (const [code, family] of FAMILIES) expect(diagnosticFamily(code)).toBe(family);
    expect(diagnosticFamily('PP-NEW-001')).toBe('Diagnostic');
    expect(devOverlayDocsUrl('PP-CAP-001')).toMatch(/docs\/diagnostics\.md#pp-cap-001$/);
  });
});

describe('devErrorPayload', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pledge-overlay-'));
    mkdirSync(join(root, 'app', 'boom'), { recursive: true });
    writeFileSync(join(root, 'app', 'boom', 'page.tsx'), 'export default function P() {\n  const d = {};\n  return d.items.map((x) => x);\n}\n');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('points at the first project frame and reads its code frame', () => {
    const err = new TypeError("Cannot read properties of undefined (reading 'map')");
    err.stack = [
      `TypeError: ${err.message}`,
      `    at P (${join(root, 'app', 'boom', 'page.tsx')}:3:12)`,
      `    at renderWithHooks (${join(root, 'node_modules', 'react-dom', 'x.js')}:1:1)`,
    ].join('\n');
    const p = devErrorPayload(err, root);
    expect(p.file).toBe('app/boom/page.tsx');
    expect(p.line).toBe(3);
    expect(p.column).toBe(12);
    expect(p.frame).toContain('> 3 |   return d.items.map((x) => x);');
    expect(p.frame).toMatch(/\|\s{12}\^/);
  });

  it('skips node_modules and transform caches, and handles verbatim Windows paths', () => {
    const err = new Error('x');
    err.stack = ['Error: x', `    at a (${join(root, 'node_modules', 'p', 'i.js')}:1:1)`, `    at b (${join(root, 'app', '.pledge-cache', 'p.1.js')}:1:1)`].join('\n');
    expect(devErrorPayload(err, root).file).toBeUndefined();
    if (process.platform === 'win32') {
      const verbatim = new Error('y');
      verbatim.stack = `Error: y\n    at P (\\\\?\\${join(root, 'app', 'boom', 'page.tsx')}:2:3)`;
      expect(devErrorPayload(verbatim, root).file).toBe('app/boom/page.tsx');
    }
  });

  it('finds the frame when the root is named through a link or a short name (Windows CI: C:\\Users\\RUNNER~1)', () => {
    // The stack names the real path; the root arrives in another form.
    const link = `${root}-link`;
    symlinkSync(root, link, 'junction');
    try {
      const err = new TypeError('boom');
      err.stack = `TypeError: boom\n    at P (${join(root, 'app', 'boom', 'page.tsx')}:3:12)`;
      const p = devErrorPayload(err, link);
      expect(p.file).toBe('app/boom/page.tsx');
      expect(p.frame).toContain('> 3 |');
    } finally {
      rmSync(link, { recursive: true, force: true });
    }
  });

  it('reports a compile error (esbuild message form) as a build error with a frame', () => {
    const file = join(root, 'app', 'boom', 'page.tsx');
    const err = new Error(`Transform failed with 1 error:\n${file}:3:9: ERROR: Unexpected "."`);
    const p = devErrorPayload(err, root);
    expect(p).toMatchObject({ kind: 'build', file: 'app/boom/page.tsx', line: 3, column: 10, message: 'Unexpected "."' });
    expect(p.frame).toContain('> 3 |');
  });

  it('escapes the embedded payload', () => {
    expect(devErrorScriptTag({ message: '</script><img src=x>' })).not.toContain('</script><img');
  });

  it('codeFrame marks the line and column', () => {
    expect(codeFrame('a\nb\nc', 2, 1)).toBe('  1 | a\n> 2 | b\n    | ^\n  3 | c');
    expect(codeFrame('a', 5)).toBe('');
  });
});
