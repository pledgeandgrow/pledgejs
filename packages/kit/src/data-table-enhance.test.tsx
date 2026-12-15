// @vitest-environment jsdom
/** The browser half of `<DataTable>`: select-all, selected count, column resizing. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { tableParams } from './data-table';
import { enhanceDataTable } from './data-table-enhance';
import { DataTable } from './react';

const params = tableParams(['title', 'status'] as const, { pageSize: 10 });
const rows = [{ id: 'a', title: 'Alpha', status: 'open' }, { id: 'b', title: 'Bravo', status: 'closed' }, { id: 'c', title: 'Charlie', status: 'open' }];
const columns = [{ key: 'title', label: 'Title', sortable: true }, { key: 'status', label: 'Status', sortable: true }];

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
});

function render(query = '', extra: Partial<Parameters<typeof DataTable>[0]> = {}): HTMLElement {
  window.history.replaceState(null, '', `/orders${query ? `?${query}` : ''}`);
  const state = params.parse(new URLSearchParams(query));
  document.body.innerHTML = renderToStaticMarkup(
    <DataTable columns={columns} rows={rows} total={30} state={state} params={params} basePath="/orders" rowKey="id" resizable
      selection={{ action: '/orders/bulk', csrfToken: 't', actions: [{ value: 'close', label: 'Close' }] }} {...extra} />,
  );
  const root = document.body.firstElementChild as HTMLElement;
  stop = enhanceDataTable(root);
  return root;
}
const col = (root: HTMLElement, key: string) => root.querySelector<HTMLElement>(`col[data-col="${key}"]`)!;
const key = (root: HTMLElement, column: string, k: string) =>
  root.querySelector(`[data-resize="${column}"]`)!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

describe('enhanceDataTable', () => {
  it('select all, the count and the bulk buttons follow the checkboxes', () => {
    const root = render();
    const all = root.querySelector<HTMLInputElement>('[data-select-all]')!;
    const boxes = [...root.querySelectorAll<HTMLInputElement>('input[name="ids"]')];
    const button = root.querySelector<HTMLButtonElement>('button[name="_bulk"]')!;
    const count = root.querySelector('[data-selected-count]')!;
    expect(button.disabled).toBe(true);

    boxes[0].checked = true;
    boxes[0].dispatchEvent(new Event('change', { bubbles: true }));
    expect(count.textContent).toBe('1 selected');
    expect(all.indeterminate).toBe(true);
    expect(button.disabled).toBe(false);

    all.checked = true;
    all.dispatchEvent(new Event('change', { bubbles: true }));
    expect(boxes.every((b) => b.checked)).toBe(true);
    expect(count.textContent).toBe('3 selected');
    expect(all.indeterminate).toBe(false);

    all.checked = false;
    all.dispatchEvent(new Event('change', { bubbles: true }));
    expect(boxes.some((b) => b.checked)).toBe(false);
    expect(count.textContent).toBe('');
    expect(button.disabled).toBe(true);
  });

  it('arrow keys resize a column and the width goes into the URL, the links and the forms', () => {
    const root = render('sort=status');
    key(root, 'title', 'ArrowRight');
    key(root, 'title', 'ArrowRight');
    expect(col(root, 'title').style.width).toBe('192px');
    expect(root.querySelector('table')!.style.tableLayout).toBe('fixed');
    expect(new URL(window.location.href).searchParams.getAll('w')).toEqual(['title:192']);
    expect(new URL(window.location.href).searchParams.get('sort')).toBe('status');
    const next = root.querySelector('a[rel="next"]')!.getAttribute('href')!;
    expect(next).toContain('page=2');
    expect(next).toContain('w=title%3A192');
    const search = root.querySelector('form[role="search"]')!;
    expect([...search.querySelectorAll<HTMLInputElement>('input[name="w"]')].map((i) => i.value)).toEqual(['title:192']);

    key(root, 'status', 'ArrowLeft');
    expect(new URL(window.location.href).searchParams.getAll('w').sort()).toEqual(['status:144', 'title:192']);
    // Other keys do nothing.
    key(root, 'status', 'Enter');
    expect(col(root, 'status').style.width).toBe('144px');
  });

  it('dragging the edge resizes, within the limits', () => {
    const root = render('w=title:200');
    const handle = root.querySelector('[data-resize="title"]')!;
    const Ev = (window.PointerEvent ?? window.MouseEvent) as typeof MouseEvent;
    const [down, move, up] = window.PointerEvent ? ['pointerdown', 'pointermove', 'pointerup'] : ['mousedown', 'mousemove', 'mouseup'];
    handle.dispatchEvent(new Ev(down, { clientX: 100, bubbles: true, cancelable: true }));
    expect(root.getAttribute('data-resizing')).toBe('title');
    document.dispatchEvent(new Ev(move, { clientX: 160, bubbles: true }));
    expect(col(root, 'title').style.width).toBe('260px');
    document.dispatchEvent(new Ev(move, { clientX: -5000, bubbles: true }));
    expect(col(root, 'title').style.width).toBe('48px');
    document.dispatchEvent(new Ev(up, { clientX: -5000, bubbles: true }));
    expect(root.hasAttribute('data-resizing')).toBe(false);
    expect(new URL(window.location.href).searchParams.getAll('w')).toEqual(['title:48']);
  });

  it('a pinned column after a resized one moves with it', () => {
    const root = render('pin=title&pin=status', { selection: undefined });
    const status = () => root.querySelector<HTMLElement>('th[data-col="status"]')!.style.left;
    expect(status()).toBe('160px');
    key(root, 'title', 'ArrowRight');
    expect(status()).toBe('176px');
    expect(root.querySelector<HTMLElement>('td[data-col="status"]')!.style.left).toBe('176px');
  });

  it('removes its listeners when stopped', () => {
    const root = render();
    stop!();
    stop = undefined;
    key(root, 'title', 'ArrowRight');
    expect(col(root, 'title').style.width).toBe('');
  });
});
