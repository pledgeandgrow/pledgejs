// @vitest-environment jsdom
/** `<Form schema>` checks the rendered fields in the browser before sending. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formFieldsFor } from './field-visibility';
import { definePermissions } from './permissions';
import { Form } from './react';
import { defineSchema, f } from './schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const Orders = defineSchema('orders', {
  id: f.id(),
  title: f.string({ min: 3 }).label('Order'),
  status: f.enum(['open', 'closed'] as const),
  cost: f.number().optional().readable('orders.cost').writable('orders.price'),
  approved: f.boolean().writable('orders.approve'),
});
const permissions = definePermissions({ roles: { clerk: ['orders.read'] } });
const as = (role: string) => ({ user: { id: role, role } });

let roots: Array<{ root: Root; el: HTMLElement }> = [];
afterEach(async () => {
  for (const { root, el } of roots) {
    await act(async () => root.unmount());
    el.remove();
  }
  roots = [];
  vi.unstubAllGlobals();
});
async function mount(node: React.ReactNode): Promise<HTMLElement> {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push({ root, el });
  await act(async () => root.render(node));
  return el;
}
const flush = async () => {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

describe('<Form schema>: checked in the browser before sending', () => {
  const submit = async (el: HTMLElement) => {
    await act(async () => { el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();
  };
  const fill = (el: HTMLElement, name: string, value: string) => { (el.querySelector(`[name="${name}"]`) as HTMLInputElement).value = value; };

  it('shows schema errors without a request, then sends once valid', async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true, data: 1, revalidate: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const el = await mount(<Form action="/orders/new" schema={Orders} fields={formFieldsFor(Orders, as('clerk'), permissions)} csrfToken="t" />);
    expect(el.querySelector('[name="cost"]')).toBeNull();
    expect(el.querySelector('[name="approved"]')).toBeNull();

    fill(el, 'title', 'ab');
    await submit(el);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(el.querySelector('[data-field="title"] [role="alert"]')?.textContent).toBeTruthy();
    expect(el.querySelector('[name="title"]')?.getAttribute('aria-invalid')).toBe('true');

    fill(el, 'title', 'Alpha');
    await submit(el);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('validate={false} leaves it to the server', async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: false, error: 'Validation failed', errors: { title: 'Too short' } }, { status: 422 }));
    vi.stubGlobal('fetch', fetchMock);
    const el = await mount(<Form action="/orders/new" schema={Orders} csrfToken="t" validate={false} />);
    fill(el, 'title', 'ab');
    await submit(el);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(el.querySelector('[data-field="title"] [role="alert"]')?.textContent).toBe('Too short');
  });
});
