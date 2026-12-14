// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIRM_FIELD } from './constants';
import { CONFIRM_ARM_DELAY_MS, ConfirmAction } from './react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** ROADMAP-2 goal 157 — the client half: typed phrase, arm delay, frame refusal. */
const CSRF = 'a'.repeat(43);

describe('<ConfirmAction>', () => {
  let container: HTMLDivElement;
  afterEach(() => {
    vi.useRealTimers();
    container?.remove();
  });

  async function mount() {
    container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => root.render(<ConfirmAction action="/actions/delete" csrfToken={CSRF} phrase="delete acme" label="Delete workspace" />));
    return { root, button: container.querySelector('button')!, input: container.querySelector(`input[name="${CONFIRM_FIELD}"]`) as HTMLInputElement };
  }

  function type(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('without JS the form posts the phrase field to the server (which checks it)', () => {
    const html = renderToString(<ConfirmAction action="/actions/delete" csrfToken={CSRF} phrase="delete acme" label="Delete workspace" />);
    expect(html).toContain(`name="${CONFIRM_FIELD}"`);
    expect(html).toMatch(/<button type="submit">Delete workspace<\/button>/);
  });

  it('stays disabled until the phrase is typed, then arms only after a delay', async () => {
    vi.useFakeTimers();
    const { button, input, root } = await mount();
    expect(button.disabled).toBe(true);
    await act(async () => type(input, 'delete acm'));
    expect(button.disabled).toBe(true);
    await act(async () => type(input, 'delete acme'));
    expect(button.disabled).toBe(true); // a click already on its way cannot land on it
    await act(async () => vi.advanceTimersByTime(CONFIRM_ARM_DELAY_MS - 1));
    expect(button.disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(button.disabled).toBe(false);
    // changing the text disarms it again
    await act(async () => type(input, 'delete acme!'));
    expect(button.disabled).toBe(true);
    act(() => root.unmount());
  });

  it('refuses to arm when the page is framed', async () => {
    vi.useFakeTimers();
    const top = Object.getOwnPropertyDescriptor(window, 'top')!;
    Object.defineProperty(window, 'top', { configurable: true, get: () => ({}) });
    try {
      const { button, input, root } = await mount();
      expect(container.textContent).toMatch(/inside another page/);
      await act(async () => type(input, 'delete acme'));
      await act(async () => vi.advanceTimersByTime(CONFIRM_ARM_DELAY_MS * 2));
      expect(button.disabled).toBe(true);
      act(() => root.unmount());
    } finally {
      Object.defineProperty(window, 'top', top);
    }
  });
});
