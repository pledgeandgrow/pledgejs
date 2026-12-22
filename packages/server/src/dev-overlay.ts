/**
 * The `pledge dev` error overlay (ROADMAP-2 goals 118 and 119, CONTRACT-V3 §6).
 *
 * One panel for everything that can break a page while you work:
 * - build errors pushed by pledgepack's dev server (`pledge:error`), with the
 *   code frame;
 * - live policy diagnostics (`pledge:diagnostics`: capability, secret,
 *   boundary, budget, CSP, integrity, entry), re-pushed on every change;
 * - server errors (the dev 500 page embeds `#__pledge_dev_error__`);
 * - server action errors (`pledge:action-error`, dispatched by the client
 *   action helper).
 * Every item links to its docs page and shows `file:line:column` plus the
 * code frame when one is known.
 *
 * `installDevOverlay` is served to the browser as its own source text
 * (`/__pledge__/dev-overlay.js`), so it must not reference anything outside
 * its own body. It builds DOM nodes with textContent only (Trusted Types
 * safe, no innerHTML) and is never served outside dev.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where each diagnostic code is documented (`docs/diagnostics.md#<code>`). */
export const DIAGNOSTICS_DOCS_URL = 'https://github.com/pledgeandgrow/pledgejs/blob/main/docs/diagnostics.md';

export interface DevOverlayItem {
  kind: 'build' | 'diagnostic' | 'server' | 'action' | 'runtime' | 'hydration';
  code?: string;
  severity?: 'error' | 'warning';
  message: string;
  file?: string;
  line?: number;
  column?: number;
  frame?: string;
  stack?: string;
  /** Hydration mismatch (goal 112): the component and the two rendered values. */
  component?: string;
  server?: string;
  client?: string;
}

/** Docs URL for a diagnostic code or an overlay kind. */
export function devOverlayDocsUrl(codeOrKind: string): string {
  return `${DIAGNOSTICS_DOCS_URL}#${codeOrKind.toLowerCase()}`;
}

/** Diagnostic family label (`PP-CAP-001` → `Capability`). */
export function diagnosticFamily(code: string): string {
  const fam: Record<string, string> = {
    CAP: 'Capability', SEC: 'Secret', BND: 'Boundary', BUD: 'Budget', CSP: 'CSP',
    POL: 'Policy', INT: 'Integrity', ENT: 'Entry',
  };
  const m = /^PP-([A-Z]+)-\d+$/.exec(code);
  return (m && fam[m[1]]) || 'Diagnostic';
}

/**
 * Installs the overlay on `win`. Returns a handle for tests. Must stay
 * self-contained: it is serialized with `Function.prototype.toString`.
 */
export function installDevOverlay(win: Window & typeof globalThis): { items: () => DevOverlayItem[]; render: () => void; openSecurityPanel: () => Promise<void> } {
  const DOCS = 'https://github.com/pledgeandgrow/pledgejs/blob/main/docs/diagnostics.md';
  const FAMILIES: Record<string, string> = {
    CAP: 'Capability', SEC: 'Secret', BND: 'Boundary', BUD: 'Budget', CSP: 'CSP',
    POL: 'Policy', INT: 'Integrity', ENT: 'Entry',
  };
  const doc = win.document;
  let buildError: DevOverlayItem | null = null;
  let serverError: DevOverlayItem | null = null;
  let actionError: DevOverlayItem | null = null;
  let hydrationError: DevOverlayItem | null = null;
  let diagnostics: DevOverlayItem[] = [];
  let dismissed = false;

  const num = (v: unknown): number | undefined => (typeof v === 'number' && v > 0 ? v : undefined);
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  const family = (code: string) => {
    const m = /^PP-([A-Z]+)-\d+$/.exec(code);
    return (m && FAMILIES[m[1]]) || 'Diagnostic';
  };
  // pledgejs's own SSR transforms (`.pledge-cache/`) are not app code: a
  // diagnostic about one is noise (CONTRACT-NOTES 2026-12-12, dev transforms).
  const isTransformCache = (p?: string) => !!p && /[\\/]\.pledge-cache[\\/]/.test(p);

  const items = (): DevOverlayItem[] =>
    [buildError, serverError, actionError, hydrationError, ...diagnostics].filter((x): x is DevOverlayItem => x !== null);

  const el = (tag: string, style: string, text?: string) => {
    const n = doc.createElement(tag);
    n.setAttribute('style', style);
    if (text !== undefined) n.textContent = text;
    return n;
  };

  const render = () => {
    const list = items();
    let root = doc.getElementById('__pledge_dev_overlay__');
    if (!list.length || dismissed) {
      if (root) root.remove();
      return;
    }
    // pledgepack's legacy overlay shows the same build error; keep one.
    if (buildError) doc.getElementById('__pledge_error_overlay')?.remove();
    if (!root) {
      root = el('div', 'position:fixed;inset:0;z-index:2147483647;background:rgba(10,10,10,0.94);color:#e6e6e6;font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow:auto;padding:24px;');
      root.id = '__pledge_dev_overlay__';
      root.setAttribute('role', 'dialog');
      root.setAttribute('aria-label', 'PledgeStack dev overlay');
      (doc.body ?? doc.documentElement).appendChild(root);
    }
    root.replaceChildren();
    const head = el('div', 'display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;');
    const errors = list.filter((i) => i.severity !== 'warning').length;
    head.appendChild(el('strong', 'color:#ff6b6b;font-size:16px;', `PledgeStack: ${errors} error(s), ${list.length - errors} warning(s)`));
    const close = el('button', 'background:#333;color:#fff;border:1px solid #555;border-radius:4px;padding:4px 10px;cursor:pointer;', 'Close');
    close.addEventListener('click', () => {
      dismissed = true;
      render();
    });
    head.appendChild(close);
    root.appendChild(head);
    for (const item of list) {
      const box = el('section', `border:1px solid ${item.severity === 'warning' ? '#8a6d1f' : '#7a2a2a'};border-radius:8px;padding:12px 16px;margin-bottom:12px;background:#141414;`);
      box.setAttribute('data-pledge-kind', item.kind);
      if (item.code) box.setAttribute('data-pledge-code', item.code);
      const label =
        item.kind === 'diagnostic' && item.code ? `${family(item.code)} · ${item.code}`
          : item.kind === 'build' ? 'Build error'
            : item.kind === 'server' ? 'Server error'
              : item.kind === 'action' ? 'Action error'
                : item.kind === 'hydration' ? `Hydration mismatch${item.component ? ` in <${item.component}>` : ''}`
                  : 'Runtime error';
      box.appendChild(el('div', `color:${item.severity === 'warning' ? '#f5c451' : '#ff6b6b'};font-weight:bold;margin-bottom:4px;`, label));
      box.appendChild(el('div', 'white-space:pre-wrap;word-break:break-word;', item.message));
      if (item.kind === 'hydration') {
        const table = el('dl', 'display:grid;grid-template-columns:max-content 1fr;gap:2px 12px;margin:8px 0 0;');
        const row = (k: string, v: string | undefined, attr: string) => {
          if (v === undefined) return;
          table.appendChild(el('dt', 'color:#999;', k));
          const dd = el('dd', 'margin:0;white-space:pre-wrap;word-break:break-word;', v);
          dd.setAttribute(attr, '');
          table.appendChild(dd);
        };
        row('Component', item.component, 'data-pledge-component');
        row('Server', item.server, 'data-pledge-server');
        row('Client', item.client, 'data-pledge-client');
        box.appendChild(table);
      }
      if (item.file) {
        const loc = item.file + (item.line ? `:${item.line}${item.column ? `:${item.column}` : ''}` : '');
        const locEl = el('div', 'color:#8ab4f8;margin-top:6px;', loc);
        locEl.setAttribute('data-pledge-location', loc);
        box.appendChild(locEl);
      }
      if (item.frame) {
        const pre = el('pre', 'background:#0b0b0b;border:1px solid #2a2a2a;border-radius:6px;padding:10px;margin:8px 0 0;overflow:auto;white-space:pre;', item.frame);
        pre.setAttribute('data-pledge-frame', '');
        box.appendChild(pre);
      }
      if (item.stack && !item.frame) box.appendChild(el('pre', 'color:#999;white-space:pre-wrap;margin:8px 0 0;font-size:12px;', item.stack));
      const docsKey = item.code ?? `${item.kind}-errors`;
      const a = el('a', 'color:#8ab4f8;display:inline-block;margin-top:8px;', `Docs: ${docsKey}`) as HTMLAnchorElement;
      a.href = `${DOCS}#${docsKey.toLowerCase()}`;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.setAttribute('data-pledge-docs', '');
      box.appendChild(a);
      root.appendChild(box);
    }
  };

  const update = () => {
    dismissed = false;
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', render, { once: true });
    else render();
  };

  const detailOf = (e: Event): Record<string, unknown> => {
    const d = (e as CustomEvent).detail;
    return d && typeof d === 'object' ? (d as Record<string, unknown>) : {};
  };

  win.addEventListener('pledge:error', (e) => {
    const d = detailOf(e);
    buildError = { kind: 'build', severity: 'error', message: str(d.message) ?? 'Build error', file: str(d.file), line: num(d.line), column: num(d.column), frame: str(d.frame) };
    update();
  });
  win.addEventListener('pledge:diagnostics', (e) => {
    const d = detailOf(e);
    const raw = Array.isArray(d.diagnostics) ? (d.diagnostics as Array<Record<string, unknown>>) : [];
    diagnostics = raw
      .filter((x) => x && typeof x === 'object' && !isTransformCache(str(x.module)) && !isTransformCache(str(x.file)))
      .map((x) => ({
        kind: 'diagnostic' as const,
        code: str(x.docs) ?? str(x.code),
        severity: x.severity === 'warning' ? ('warning' as const) : ('error' as const),
        message: str(x.message) ?? String(x.code ?? 'diagnostic'),
        file: str(x.file) ?? str(x.module),
        line: num(x.line),
        column: num(x.column),
        frame: str(x.frame),
      }));
    update();
  });
  win.addEventListener('pledge:action-error', (e) => {
    const d = detailOf(e);
    actionError = { kind: 'action', severity: 'error', message: str(d.message) ?? 'Action failed', file: str(d.file), line: num(d.line), column: num(d.column), frame: str(d.frame), stack: str(d.stack) };
    update();
  });
  // Hydration mismatch reported by pledgestack-client's onRecoverableError (goal 112).
  win.addEventListener('pledge:hydration-error', (e) => {
    const d = detailOf(e);
    hydrationError = {
      kind: 'hydration', severity: 'error', message: str(d.message) ?? 'Hydration mismatch',
      component: str(d.component), server: str(d.server), client: str(d.client),
      file: str(d.file), line: num(d.line), column: num(d.column), stack: str(d.componentStack),
    };
    update();
  });
  // A page that failed on the server is stale once a module changes:
  // reload it to render again. pledgepack's update can arrive before the
  // dev SSR has picked up the edit, and reloading then shows the same 500
  // with no further update to recover from. So first ask the server for the
  // page until it no longer fails (or ~10 s pass), then reload.
  let recovering = false;
  const reloadWhenServerRecovers = () => {
    if (recovering) return;
    recovering = true;
    let tries = 0;
    const retryOrReload = (failed: boolean) => {
      tries++;
      if (!failed || tries >= 40) win.location.reload();
      else win.setTimeout(attempt, 250);
    };
    const attempt = () => {
      win.fetch(win.location.href, { headers: { accept: 'text/html' }, cache: 'no-store' })
        .then((r) => retryOrReload(r.status >= 500))
        .catch(() => retryOrReload(true));
    };
    attempt();
  };
  const afterChange = () => {
    if (serverError) {
      reloadWhenServerRecovers();
      return;
    }
    buildError = null;
    update();
  };
  win.addEventListener('pledge:hmr-success', afterChange);
  win.addEventListener('pledge:update', afterChange);
  // A Fast Refresh may have added a Tailwind class: fetch the styles again.
  win.addEventListener('pledge:update', () => {
    const link = win.document.querySelector<HTMLLinkElement>('link[rel="stylesheet"][href^="/__pledge__/client.css"]');
    if (!link) return;
    const fresh = link.cloneNode() as HTMLLinkElement;
    fresh.href = `/__pledge__/client.css?t=${Date.now()}`;
    // The old sheet stays until the new one is in: no unstyled flash.
    fresh.addEventListener('load', () => link.remove());
    fresh.addEventListener('error', () => fresh.remove());
    link.after(fresh);
  });
  // pledgepack serves a module that fails to transform as one that throws
  // `Transform error: <message>\n  --> file:line:col\n<frame>`; show it as a
  // build error with its location and frame.
  win.addEventListener('error', (e) => {
    const msg = String((e as ErrorEvent).message ?? '');
    const at = msg.indexOf('Transform error: ');
    if (at === -1) return;
    const text = msg.slice(at + 'Transform error: '.length).replace(/^error:\s*/, '');
    const loc = /-->\s*([^\s:]+(?::[^\s:]+)*?):(\d+):(\d+)/.exec(text);
    const lines = text.split('\n');
    const frameStart = lines.findIndex((l) => /^\s*-->/.test(l));
    buildError = {
      kind: 'build',
      severity: 'error',
      message: lines[0],
      file: loc?.[1],
      line: loc ? Number(loc[2]) : undefined,
      column: loc ? Number(loc[3]) : undefined,
      frame: frameStart === -1 ? undefined : lines.slice(frameStart + 1).join('\n') || undefined,
    };
    update();
  });

  const readServerError = () => {
    const node = doc.getElementById('__pledge_dev_error__');
    if (!node?.textContent) return;
    try {
      const d = JSON.parse(node.textContent) as Record<string, unknown>;
      serverError = { kind: d.kind === 'build' ? 'build' : 'server', severity: 'error', message: str(d.message) ?? 'Server error', file: str(d.file), line: num(d.line), column: num(d.column), frame: str(d.frame), stack: str(d.stack) };
      update();
    } catch {
      // A malformed payload is ignored; the error page itself still shows.
    }
  };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', readServerError, { once: true });
  else readServerError();

  // ── Security panel (ROADMAP-2 goal 122, ROADMAP goal 86) ────────────────
  // Per route: capabilities used / granted / ungranted, permissions checked,
  // validated inputs and shipped JS, from /__pledge__/security-panel.json.
  // Opened from the "Security" button or Alt+Shift+S.
  const PANEL_ID = '__pledge_security_panel__';
  let panelOpen = false;
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const closeSecurityPanel = () => {
    panelOpen = false;
    doc.getElementById(PANEL_ID)?.remove();
    doc.getElementById('__pledge_devtools_toggle__')?.setAttribute('aria-expanded', 'false');
  };
  const routeMatches = (pattern: string, path: string) => {
    const re = '^' + pattern.split('/').map((seg) => (seg.startsWith(':') || seg.startsWith('*') ? '[^/]+' : seg.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join('/') + '/?$';
    try {
      return new RegExp(re).test(path);
    } catch {
      return pattern === path;
    }
  };
  const renderSecurityPanel = (data: Record<string, unknown>) => {
    doc.getElementById(PANEL_ID)?.remove();
    const panel = el('aside', 'position:fixed;top:0;right:0;bottom:0;width:min(560px,100vw);z-index:2147483646;background:#111;color:#e6e6e6;border-left:1px solid #333;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow:auto;padding:16px;box-shadow:-8px 0 24px rgba(0,0,0,0.5);');
    panel.id = PANEL_ID;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'PledgeStack security panel');
    const routes = Array.isArray(data.routes) ? (data.routes as Array<Record<string, unknown>>) : [];
    const head = el('div', 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px;');
    const title = el('strong', 'font-size:15px;', `Security · ${routes.length} route(s) · policy ${str(data.mode) ?? 'unknown'}`);
    title.setAttribute('data-pledge-panel-title', '');
    head.appendChild(title);
    const close = el('button', 'background:#333;color:#fff;border:1px solid #555;border-radius:4px;padding:4px 10px;cursor:pointer;', 'Close');
    close.addEventListener('click', closeSecurityPanel);
    head.appendChild(close);
    panel.appendChild(head);
    const note = data.source === 'build'
      ? 'Used capabilities and JS from the last `pledge build`.'
      : data.source === 'dev'
        ? 'Declared capabilities (export const capabilities); used capabilities and JS sizes come from `pledge build`.'
        : str(data.unavailable) ?? 'No data.';
    panel.appendChild(el('p', 'color:#999;margin:0 0 12px;', note));
    for (const r of routes) {
      const path = str(r.path) ?? '?';
      const current = routeMatches(path, win.location.pathname);
      const box = el('section', `border:1px solid ${current ? '#6c63ff' : '#2a2a2a'};border-radius:8px;padding:10px 12px;margin-bottom:10px;background:#161616;`);
      box.setAttribute('data-pledge-route', path);
      if (current) box.setAttribute('data-pledge-current', '');
      box.appendChild(el('div', 'font-weight:bold;color:#fff;', path + (current ? '  (this page)' : '')));
      box.appendChild(el('div', 'color:#888;margin-bottom:6px;', str(r.file) ?? ''));
      const caps = (r.capabilities && typeof r.capabilities === 'object' ? r.capabilities : {}) as Record<string, unknown>;
      const js = (r.js && typeof r.js === 'object' ? r.js : {}) as Record<string, unknown>;
      const bytes = typeof js.bytes === 'number' ? js.bytes : 0;
      const budget = typeof js.budget === 'number' ? js.budget : 0;
      const kb = (n: number) => `${(n / 1000).toFixed(1)} kB`;
      const dl = el('dl', 'display:grid;grid-template-columns:max-content 1fr;gap:2px 12px;margin:0;');
      const row = (label: string, field: string, value: string, color = '#e6e6e6') => {
        dl.appendChild(el('dt', 'color:#999;', label));
        const dd = el('dd', `margin:0;color:${color};word-break:break-word;`, value);
        dd.setAttribute('data-pledge-field', field);
        dl.appendChild(dd);
      };
      const ungranted = list(caps.ungranted);
      row('Capabilities', 'capabilities', list(caps.used).join(', ') || 'none');
      row('Granted', 'granted', list(caps.granted).join(', ') || 'none');
      row('Ungranted', 'ungranted', ungranted.join(', ') || 'none', ungranted.length ? '#ff6b6b' : '#7bd88f');
      row('Permissions', 'permissions', list(r.permissions).join(', ') || 'none checked');
      row('Validated inputs', 'inputs', list(r.validatedInputs).join(', ') || 'none');
      row('JS', 'js', data.source === 'dev' && bytes === 0 ? `measured by pledge build (budget ${kb(budget)})` : `${kb(bytes)} of ${kb(budget)}`, js.overBudget === true ? '#ff6b6b' : '#e6e6e6');
      box.appendChild(dl);
      for (const w of list(r.warnings)) {
        const warn = el('div', 'color:#f5c451;margin-top:6px;', `⚠ ${w}`);
        warn.setAttribute('data-pledge-warning', '');
        box.appendChild(warn);
      }
      panel.appendChild(box);
    }
    (doc.body ?? doc.documentElement).appendChild(panel);
    doc.getElementById('__pledge_devtools_toggle__')?.setAttribute('aria-expanded', 'true');
  };
  const openSecurityPanel = async (): Promise<void> => {
    panelOpen = true;
    let data: Record<string, unknown>;
    try {
      const r = await win.fetch('/__pledge__/security-panel.json', { cache: 'no-store', headers: { accept: 'application/json' } });
      const parsed: unknown = await r.json();
      data = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch (err) {
      data = { routes: [], unavailable: `Could not load the security panel: ${String(err)}` };
    }
    if (panelOpen) renderSecurityPanel(data);
  };
  const mountToggle = () => {
    if (doc.getElementById('__pledge_devtools_toggle__')) return;
    const toggle = el('button', 'position:fixed;right:12px;bottom:12px;z-index:2147483645;background:#1b1b1b;color:#e6e6e6;border:1px solid #444;border-radius:999px;padding:6px 12px;font:12px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;cursor:pointer;opacity:0.85;', 'Security');
    toggle.id = '__pledge_devtools_toggle__';
    toggle.setAttribute('type', 'button');
    toggle.setAttribute('aria-label', 'Open the PledgeStack security panel (Alt+Shift+S)');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.addEventListener('click', () => {
      if (panelOpen) closeSecurityPanel();
      else void openSecurityPanel();
    });
    (doc.body ?? doc.documentElement).appendChild(toggle);
  };
  win.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && (e.key === 'S' || e.key === 's')) {
      if (panelOpen) closeSecurityPanel();
      else void openSecurityPanel();
    }
  });
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', mountToggle, { once: true });
  else mountToggle();

  return { items, render, openSecurityPanel };
}

/** The ES module served at `/__pledge__/dev-overlay.js`. */
export function devOverlayModuleSource(): string {
  return `// PledgeStack dev overlay (generated; dev only).\n(${installDevOverlay.toString()})(window);\n`;
}

/** Element id of the server-error payload embedded in dev 500 pages. */
export const DEV_ERROR_ELEMENT_ID = '__pledge_dev_error__';

export interface DevErrorPayload {
  /** `build` when the module failed to compile (esbuild), else a runtime server error. */
  kind?: 'build' | 'server';
  message: string;
  file?: string;
  line?: number;
  column?: number;
  frame?: string;
  stack?: string;
}

/** Builds a `  11 | …\n> 12 | …\n     |     ^` code frame around `line`/`column` (1-based). */
export function codeFrame(source: string, line: number, column = 0, context = 2): string {
  const lines = source.split(/\r?\n/);
  if (line < 1 || line > lines.length) return '';
  const start = Math.max(1, line - context);
  const end = Math.min(lines.length, line + context);
  const width = String(end).length;
  const out: string[] = [];
  for (let n = start; n <= end; n++) {
    const marker = n === line ? '>' : ' ';
    out.push(`${marker} ${String(n).padStart(width)} | ${lines[n - 1]}`);
    if (n === line && column > 0) out.push(`  ${' '.repeat(width)} | ${' '.repeat(column - 1)}^`);
  }
  return out.join('\n');
}

/** `at fn (/x/y.ts:1:2)` / `at /x/y.ts:1:2` → [location, line, column]. */
function stackLocation(frame: string): [string, string, string] | null {
  const t = frame.trim().replace(/^at\s+/, '');
  const inner = /\(([^()]*(?:\([^()]*\)[^()]*)*)\)$/.exec(t)?.[1] ?? t;
  const m = /^(.*):(\d+):(\d+)$/.exec(inner);
  return m ? [m[1], m[2], m[3]] : null;
}

/**
 * `p` with symlinks and Windows 8.3 short names (`C:\Users\RUNNER~1`)
 * resolved, or `p` itself when it does not exist. Stack traces name files by
 * their real path, so the root must be compared in the same form.
 */
function realPath(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
}

/**
 * The first stack frame inside the project (not node_modules, not
 * pledgejs's own transform cache), with a code frame read from disk.
 */
export function devErrorPayload(err: unknown, rootDir: string): DevErrorPayload {
  const e = err instanceof Error ? err : new Error(String(err));
  const payload: DevErrorPayload = { message: `${e.name}: ${e.message}`, stack: e.stack };
  const root = realPath(resolve(rootDir));
  // A compile error from the dev SSR transform (esbuild) carries its location,
  // either as `errors[0].location` or, once it crossed the module-hook
  // thread, only in the message (`<file>:<line>:<col>: ERROR: <text>`).
  let loc = (err as { errors?: Array<{ text?: string; location?: { file?: string; line?: number; column?: number; lineText?: string } }> })?.errors?.[0];
  const inMessage = /^(.+?):(\d+):(\d+): ERROR: (.+)$/m.exec(e.message);
  if (!loc?.location && inMessage) loc = { text: inMessage[4], location: { file: inMessage[1].trim(), line: Number(inMessage[2]), column: Number(inMessage[3]) } };
  if (loc?.location?.file && typeof loc.location.line === 'number') {
    const abs = realPath(resolve(loc.location.file));
    const rel = relative(root, abs);
    const column = (loc.location.column ?? 0) + 1;
    return {
      kind: 'build',
      message: loc.text ?? e.message,
      file: rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : loc.location.file,
      line: loc.location.line,
      column,
      frame: existsSync(abs) ? codeFrame(readFileSync(abs, 'utf-8'), loc.location.line, column) : undefined,
    };
  }
  for (const raw of (e.stack ?? '').split('\n').slice(1)) {
    const loc = stackLocation(raw);
    if (!loc) continue;
    let file = loc[0];
    try {
      if (file.startsWith('file:')) file = fileURLToPath(file);
    } catch {
      continue;
    }
    // pledgepack's source maps name Windows sources by verbatim path (`\\?\C:\…`).
    file = file.replace(/^\\\\\?\\/, '');
    if (!isAbsolute(file)) continue;
    const abs = realPath(resolve(file));
    const rel = relative(root, abs);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
    const parts = rel.split(sep);
    if (parts.includes('node_modules') || parts.includes('.pledge-cache') || parts[0] === '.pledge') continue;
    payload.file = rel.split(sep).join('/');
    payload.line = Number(loc[1]);
    payload.column = Number(loc[2]);
    if (existsSync(abs)) {
      try {
        payload.frame = codeFrame(readFileSync(abs, 'utf-8'), payload.line, payload.column);
      } catch {
        // unreadable: no frame
      }
    }
    break;
  }
  return payload;
}

/** `<script type="application/json">` carrying the payload (`<` escaped so it cannot close the tag). */
export function devErrorScriptTag(payload: DevErrorPayload): string {
  return `<script type="application/json" id="${DEV_ERROR_ELEMENT_ID}">${JSON.stringify(payload).replace(/</g, '\\u003c')}</script>`;
}
