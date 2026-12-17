// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The sign-in page's guard must not load React.
vi.mock('react', () => {
  throw new Error('guard-fields loaded react');
});

import { attachGuard, guardFields, guardFieldsHtml } from './guard-fields';
import { checkPow } from './pow';
import type { FormGuard } from './form-guard';

const guard: FormGuard = { token: 'tok"<en>', honeypot: 'website', challenge: 'chal', difficulty: 4, noScript: false, minFillMs: 300 };

function formWith(markup: string): { form: HTMLFormElement; el: HTMLElement } {
  document.body.innerHTML = `<form method="post" action="/x"><pledge-sprout>${markup}</pledge-sprout><input name="email"><button type="submit">Go</button></form>`;
  return { form: document.querySelector('form')!, el: document.querySelector('pledge-sprout')! };
}

beforeEach(() => {
  document.body.innerHTML = '';
});
afterEach(() => {
  vi.useRealTimers();
});

describe('guard fields without React', () => {
  it('renders the token, an empty puzzle field, the honeypot and a noscript notice, escaped', () => {
    const out = guardFieldsHtml(guard).value;
    expect(out).toContain('<input type="hidden" name="_guard" value="tok&quot;&lt;en&gt;"/>');
    expect(out).toContain('<input type="hidden" name="_pow" value=""/>');
    expect(out).toContain('<div hidden="" aria-hidden="true"><label>Leave this field empty<input type="text" name="website" value="" tabindex="-1" autocomplete="off"/></label></div>');
    expect(out).toContain('<noscript>');
    expect(guardFieldsHtml({ ...guard, noScript: true }).value).not.toContain('<noscript>');
    expect(guardFields.render({ guard }).value).toBe(out);
  });

  it('holds the submit, solves the puzzle, waits the fill time and submits again', async () => {
    const { form, el } = formWith(guardFieldsHtml(guard).value);
    const submitted = vi.fn();
    form.requestSubmit = vi.fn(function (this: HTMLFormElement) {
      submitted(new FormData(form).get('_pow'));
    }) as never;
    const started = Date.now();
    guardFields.grow(el, { guard });
    const ev = new Event('submit', { cancelable: true }) as SubmitEvent;
    form.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    // A second submit while solving is held too, and does not start a second solve.
    const again = new Event('submit', { cancelable: true });
    form.dispatchEvent(again);
    expect(again.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(submitted).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(guard.minFillMs);
    const nonce = submitted.mock.calls[0][0] as string;
    expect(checkPow(guard.challenge, nonce, guard.difficulty)).toBe(true);
    // Once ready, the real submit goes through.
    const final = new Event('submit', { cancelable: true });
    form.dispatchEvent(final);
    expect(final.defaultPrevented).toBe(false);
  });

  it('reports a guard outside a form', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    document.body.innerHTML = `<pledge-sprout>${guardFieldsHtml(guard).value}</pledge-sprout>`;
    guardFields.grow(document.querySelector('pledge-sprout')!, { guard });
    expect(err).toHaveBeenCalledWith(expect.stringMatching(/inside a <form>/));
    err.mockRestore();
  });

  it('detaches', () => {
    const { form } = formWith(guardFieldsHtml(guard).value);
    const detach = attachGuard(form, form.querySelector('input[name="_pow"]')!, guard);
    detach();
    const ev = new Event('submit', { cancelable: true });
    form.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });
});
