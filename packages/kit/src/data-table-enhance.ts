/**
 * Browser behaviour for `<DataTable>` that cannot be a link or a form:
 * resizing a column by dragging its edge (or with the arrow keys), "select
 * all", and a live count of selected rows. Plain DOM, no React, so it also
 * runs on a table the HTML renderer produced.
 *
 * Widths are written back to the URL (`w=title:240`) and into every link
 * and GET form of the table, so they survive sorting, paging and sharing.
 */

import { DEFAULT_PINNED_WIDTH, MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH, SELECT_FIELD, WIDTH_PARAM } from './data-table';

const KEY_STEP = 16;
const clamp = (px: number) => Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(px)));
const cssKey = (key: string) => key.replace(/["\\]/g, '\\$&');

/** Wires one `[data-pledge-datatable]` element (or a wrapper around it). Returns a function that removes the listeners. */
export function enhanceDataTable(root: HTMLElement): () => void {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const table = root.querySelector('table');
  if (!table || !win) return () => undefined;
  const off: Array<() => void> = [];
  const on = <T extends EventTarget>(target: T, type: string, fn: (e: Event) => void, opts?: AddEventListenerOptions) => {
    target.addEventListener(type, fn, opts);
    off.push(() => target.removeEventListener(type, fn, opts));
  };

  // ── Selection ────────────────────────────────────────────────────────────
  const boxes = () => [...table.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][name="${SELECT_FIELD}"]`)];
  const selectAll = table.querySelector<HTMLInputElement>('input[data-select-all]');
  const form = root.querySelector<HTMLFormElement>('form[data-pledge-selection]');
  const refreshSelection = () => {
    const all = boxes();
    const n = all.filter((b) => b.checked).length;
    if (selectAll) {
      selectAll.checked = all.length > 0 && n === all.length;
      selectAll.indeterminate = n > 0 && n < all.length;
    }
    const count = root.querySelector('[data-selected-count]');
    if (count) count.textContent = n ? `${n} selected` : '';
    for (const b of form?.querySelectorAll<HTMLButtonElement>('button[type="submit"]') ?? []) b.disabled = n === 0;
  };
  if (form) {
    on(table, 'change', (e) => {
      const t = e.target as HTMLInputElement | null;
      if (!t || t.type !== 'checkbox') return;
      if (t === selectAll) for (const b of boxes()) b.checked = t.checked;
      refreshSelection();
    });
    refreshSelection();
  }

  // ── Resizing ─────────────────────────────────────────────────────────────
  const widths = new Map<string, number>();
  const cols = () => [...table.querySelectorAll<HTMLTableColElement>('colgroup > col[data-col]')];
  const colOf = (key: string) => table.querySelector<HTMLTableColElement>(`colgroup > col[data-col="${cssKey(key)}"]`);
  const headOf = (key: string) => table.querySelector<HTMLElement>(`thead th[data-col="${cssKey(key)}"]`);

  /** Switches to fixed layout at the widths currently on screen, once. */
  const freeze = () => {
    if (table.style.tableLayout === 'fixed') return;
    const measured = cols().map((c) => {
      const key = c.dataset.col!;
      return [c, parseFloat(c.style.width) || headOf(key)?.getBoundingClientRect().width || DEFAULT_PINNED_WIDTH] as const;
    });
    for (const [c, w] of measured) c.style.width = `${Math.round(w)}px`;
    table.style.tableLayout = 'fixed';
    table.style.borderSpacing = '0';
    table.style.width = `${Math.round(measured.reduce((s, [, w]) => s + w, 0))}px`;
  };
  const currentWidth = (key: string) => parseFloat(colOf(key)?.style.width ?? '') || headOf(key)?.getBoundingClientRect().width || DEFAULT_PINNED_WIDTH;

  const apply = (key: string, px: number) => {
    freeze();
    const col = colOf(key);
    if (!col) return;
    const w = clamp(px);
    col.style.width = `${w}px`;
    widths.set(key, w);
    table.querySelector(`[data-resize="${cssKey(key)}"]`)?.setAttribute('aria-valuenow', String(w));
    table.style.width = `${Math.round(cols().reduce((s, c) => s + (parseFloat(c.style.width) || 0), 0))}px`;
    // Pinned columns sit at the sum of the widths before them.
    let left = 0;
    for (const c of cols()) {
      const k = c.dataset.col!;
      const pinnedCells = table.querySelectorAll<HTMLElement>(`[data-col="${cssKey(k)}"][data-pinned]`);
      const select = k === '_select' && table.querySelector<HTMLElement>('th[data-col="_select"]')?.style.position === 'sticky';
      if (!pinnedCells.length && !select) continue;
      for (const cell of pinnedCells) cell.style.left = `${left}px`;
      left += parseFloat(c.style.width) || 0;
    }
  };

  /** Writes the widths into the address bar and into the table's own links and forms. */
  const persist = () => {
    if (!widths.size) return;
    const rewrite = (params: URLSearchParams) => {
      const merged = new Map<string, number>();
      for (const entry of params.getAll(WIDTH_PARAM)) {
        const i = entry.lastIndexOf(':');
        if (i > 0) merged.set(entry.slice(0, i), Number(entry.slice(i + 1)));
      }
      for (const [k, w] of widths) merged.set(k, w);
      params.delete(WIDTH_PARAM);
      for (const [k, w] of merged) if (Number.isFinite(w)) params.append(WIDTH_PARAM, `${k}:${w}`);
    };
    try {
      const here = new URL(win.location.href);
      rewrite(here.searchParams);
      win.history.replaceState(win.history.state, '', here);
    } catch {
      /* a sandboxed page without history access keeps the widths until reload */
    }
    for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const raw = a.getAttribute('href')!;
      if (!raw.startsWith('/') || raw.startsWith('//')) continue;
      const u = new URL(raw, win.location.origin);
      rewrite(u.searchParams);
      a.setAttribute('href', `${u.pathname}${u.search}${u.hash}`);
    }
    for (const f of root.querySelectorAll<HTMLFormElement>('form[method="get" i]')) {
      for (const old of f.querySelectorAll(`input[type="hidden"][name="${WIDTH_PARAM}"]`)) old.remove();
      const params = new URLSearchParams(new URL(win.location.href).search);
      for (const entry of params.getAll(WIDTH_PARAM)) {
        const input = doc.createElement('input');
        input.type = 'hidden';
        input.name = WIDTH_PARAM;
        input.value = entry;
        f.appendChild(input);
      }
    }
  };

  // The server could only guess the width of a column that has none set.
  for (const handle of table.querySelectorAll<HTMLElement>('[data-resize]')) {
    const w = Math.round(currentWidth(handle.dataset.resize!));
    if (w > 0) handle.setAttribute('aria-valuenow', String(clamp(w)));
  }

  let drag: { key: string; startX: number; startW: number } | null = null;
  const start = (e: Event) => {
    const handle = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-resize]');
    if (!handle || !table.contains(handle)) return;
    e.preventDefault();
    freeze();
    const key = handle.dataset.resize!;
    drag = { key, startX: (e as MouseEvent).clientX, startW: currentWidth(key) };
    root.setAttribute('data-resizing', key);
  };
  const move = (e: Event) => {
    if (drag) apply(drag.key, drag.startW + ((e as MouseEvent).clientX - drag.startX));
  };
  const end = () => {
    if (!drag) return;
    drag = null;
    root.removeAttribute('data-resizing');
    persist();
  };
  const pointer = 'PointerEvent' in win;
  on(table, pointer ? 'pointerdown' : 'mousedown', start);
  on(doc, pointer ? 'pointermove' : 'mousemove', move);
  on(doc, pointer ? 'pointerup' : 'mouseup', end);
  if (pointer) on(doc, 'pointercancel', end);
  on(table, 'keydown', (e) => {
    const k = (e as KeyboardEvent).key;
    const handle = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-resize]');
    if (!handle || (k !== 'ArrowLeft' && k !== 'ArrowRight')) return;
    e.preventDefault();
    const key = handle.dataset.resize!;
    apply(key, currentWidth(key) + (k === 'ArrowRight' ? KEY_STEP : -KEY_STEP));
    persist();
  });
  // A click that ends a drag on the header must not also follow the sort link.
  on(table, 'click', (e) => {
    if ((e.target as HTMLElement | null)?.closest('[data-resize]')) e.preventDefault();
  });

  return () => {
    for (const f of off) f();
  };
}
