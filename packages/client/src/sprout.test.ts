// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

const hydrateRoot = vi.fn((_el: Element, _node: unknown, _opts?: unknown) => ({ unmount: vi.fn() }));
const render = vi.fn();
const createRoot = vi.fn((_el: Element) => ({ render, unmount: vi.fn() }));
vi.mock('react-dom/client', () => ({
  hydrateRoot: (el: Element, node: unknown, opts: unknown) => hydrateRoot(el, node, opts),
  createRoot: (el: Element) => createRoot(el),
}));

import { mountSprout, sprout, whenReady } from './sprout';
import { vanillaSprout } from './vanilla';
import { html } from 'pledgestack-shared';

const Hello = sprout('Hello', ({ who }: { who: string }) => createElement('b', null, `hi ${who}`));

function plant(attrs: Record<string, string>, inner = '<b>hi x</b>'): HTMLElement {
  const el = document.createElement('pledge-sprout');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.innerHTML = inner;
  document.body.appendChild(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = '';
  hydrateRoot.mockClear();
  createRoot.mockClear();
  render.mockClear();
});

describe('mountSprout', () => {
  it('hydrates server HTML with the props from data-props', () => {
    const el = plant({ 'data-sprout': 'Hello', 'data-grow': 'load', 'data-props': '{"who":"x"}' });
    expect(mountSprout('Hello', Hello)).toBe(1);
    expect(hydrateRoot).toHaveBeenCalledTimes(1);
    const [target, node] = hydrateRoot.mock.calls[0];
    expect(target).toBe(el);
    expect((node as { props: unknown }).props).toEqual({ who: 'x' });
    expect(el.hasAttribute('data-grown')).toBe(true);
  });

  it('renders from scratch for ssr: false sprouts', () => {
    plant({ 'data-sprout': 'Hello', 'data-grow': 'load', 'data-ssr': '0', 'data-props': '{"who":"y"}' }, '');
    mountSprout('Hello', Hello);
    expect(createRoot).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(1);
    expect(hydrateRoot).not.toHaveBeenCalled();
  });

  it('grows each instance once and only matching names', () => {
    plant({ 'data-sprout': 'Hello', 'data-grow': 'load', 'data-props': '{"who":"a"}' });
    plant({ 'data-sprout': 'Other', 'data-grow': 'load', 'data-props': '{}' });
    expect(mountSprout('Hello', Hello)).toBe(1);
    expect(mountSprout('Hello', Hello)).toBe(0);
    expect(hydrateRoot).toHaveBeenCalledTimes(1);
  });

  it('refuses a file whose sprout name differs from the entry name', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    plant({ 'data-sprout': 'Wrong', 'data-grow': 'load', 'data-props': '{}' });
    expect(mountSprout('Wrong', Hello)).toBe(0);
    expect(err).toHaveBeenCalledWith(expect.stringMatching(/exports "Hello" but is named "Wrong"/));
    err.mockRestore();
  });

  it('skips instances with unreadable props', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    plant({ 'data-sprout': 'Hello', 'data-grow': 'load', 'data-props': '{bad' });
    expect(mountSprout('Hello', Hello)).toBe(0);
    err.mockRestore();
  });

  it("waits for the first interaction with grow='interaction'", () => {
    const el = plant({ 'data-sprout': 'Hello', 'data-grow': 'interaction', 'data-props': '{"who":"z"}' });
    mountSprout('Hello', Hello);
    expect(hydrateRoot).not.toHaveBeenCalled();
    el.dispatchEvent(new Event('focusin'));
    expect(hydrateRoot).toHaveBeenCalledTimes(1);
  });
});

describe('whenReady', () => {
  it("grows when the media query matches for grow='media'", () => {
    const listeners: ((e: { matches: boolean }) => void)[] = [];
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: (_: string, h: (e: { matches: boolean }) => void) => listeners.push(h), removeEventListener: vi.fn() })) as never;
    const grow = vi.fn();
    whenReady(document.body, 'media', '(min-width: 1px)', grow);
    expect(grow).not.toHaveBeenCalled();
    listeners[0]({ matches: true });
    expect(grow).toHaveBeenCalledTimes(1);
  });

  it('can be cancelled', () => {
    const grow = vi.fn();
    const cancel = whenReady(document.body, 'interaction', null, grow);
    cancel();
    document.body.dispatchEvent(new Event('pointerdown'));
    expect(grow).not.toHaveBeenCalled();
  });
});

describe('sprout() inside a React-rendered page', () => {
  it('writes the same wrapper pledgestack-html writes', () => {
    const out = renderToString(createElement(Hello, { who: 'r', grow: 'idle' }));
    expect(out).toBe('<pledge-sprout data-sprout="Hello" data-grow="idle" data-props="{&quot;who&quot;:&quot;r&quot;}"><b>hi r</b></pledge-sprout>');
  });

  it('renders vanilla sprouts too, with the same wrapper and escaped markup', () => {
    const Tag = vanillaSprout('Tag', { render: ({ t }: { t: string }) => html`<i>${t}</i>`, grow() {} });
    const out = renderToString(createElement('main', null, createElement(Tag as never, { t: '<x>', grow: 'load' })));
    expect(out).toBe('<main><pledge-sprout data-sprout="Tag" data-grow="load" data-props="{&quot;t&quot;:&quot;&lt;x&gt;&quot;}"><i>&lt;x&gt;</i></pledge-sprout></main>');
  });
});
