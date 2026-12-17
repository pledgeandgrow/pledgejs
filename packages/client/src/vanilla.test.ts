// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// The React-free sprout runtime must never load React: fail loudly if it does.
vi.mock('react', () => {
  throw new Error('pledgestack/sprout loaded react');
});
vi.mock('react-dom/client', () => {
  throw new Error('pledgestack/sprout loaded react-dom');
});

import { getSproutAdapter, mountSprout, registerSproutAdapter, vanillaSprout } from './sprouts';
import { SPROUT, getSproutCreateElement, setSproutCreateElement } from 'pledgestack-shared';

const Counter = vanillaSprout('Counter', {
  render: ({ start }: { start: number }) => `count ${start}`,
  grow(el, { start }, { hydrated }) {
    const button = el.ownerDocument.createElement('button');
    let n = start;
    button.textContent = `count ${n}`;
    button.addEventListener('click', () => {
      button.textContent = `count ${++n}`;
    });
    if (hydrated) el.replaceChildren(button);
    else el.append(button);
    el.dataset.hydrated = String(hydrated);
  },
});

function plant(attrs: Record<string, string>, inner = ''): HTMLElement {
  const el = document.createElement('pledge-sprout');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (inner) el.textContent = inner;
  document.body.appendChild(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('vanillaSprout()', () => {
  it('records a vanilla sprout with ssr on when it has render', () => {
    expect(Counter[SPROUT]).toMatchObject({ name: 'Counter', runtime: 'vanilla', ssr: true });
    expect(vanillaSprout('Bare', { grow() {} })[SPROUT].ssr).toBe(false);
    expect(Counter.sproutName).toBe('Counter');
  });

  it('validates the definition', () => {
    expect(() => vanillaSprout('X', {} as never)).toThrow(/expected \{ render\?, grow \}/);
    expect(() => vanillaSprout('X', { grow() {} }, { ssr: true })).toThrow(/needs a render function/);
    expect(() => vanillaSprout('bad name', { grow() {} })).toThrow(/invalid name/);
  });

  it('needs a registered createElement to be called as a component', () => {
    const saved = getSproutCreateElement();
    setSproutCreateElement(undefined as never);
    try {
      expect(() => (Counter as unknown as (p: object) => unknown)({ start: 1 })).toThrow(/outside a React-rendered page/);
    } finally {
      setSproutCreateElement(saved as never);
    }
  });

  it('renders through the registered createElement inside a React-rendered page', () => {
    const saved = getSproutCreateElement();
    const h = vi.fn((type: string, props: Record<string, unknown> | null) => ({ type, props }));
    setSproutCreateElement(h);
    try {
      const out = (Counter as unknown as (p: object) => { props: Record<string, unknown> })({ start: '<1>', grow: 'idle' });
      expect(h).toHaveBeenCalledWith('pledge-sprout', expect.anything());
      expect(out.props).toEqual({
        'data-sprout': 'Counter',
        'data-grow': 'idle',
        'data-props': '{"start":"<1>"}',
        dangerouslySetInnerHTML: { __html: 'count &lt;1&gt;' },
      });
      const Jsxish = vanillaSprout('Jsxish', { render: () => ({ some: 'node' }), grow() {} });
      expect(() => (Jsxish as unknown as (p: object) => unknown)({})).toThrow(/must return an html/);
      expect(() => (Counter as unknown as (p: object) => unknown)({ start: () => 1 })).toThrow(/is a function/);
    } finally {
      setSproutCreateElement(saved as never);
    }
  });
});

describe('mountSprout with the vanilla adapter', () => {
  it('grows server HTML with the props, without React', () => {
    const el = plant({ 'data-sprout': 'Counter', 'data-grow': 'load', 'data-props': '{"start":3}' }, 'count 3');
    expect(mountSprout('Counter', Counter)).toBe(1);
    expect(el.dataset.hydrated).toBe('true');
    expect(el.hasAttribute('data-grown')).toBe(true);
    const button = el.querySelector('button')!;
    button.click();
    expect(button.textContent).toBe('count 4');
  });

  it('lets the sprout build its DOM when there is no server HTML', () => {
    const el = plant({ 'data-sprout': 'Counter', 'data-grow': 'load', 'data-ssr': '0', 'data-props': '{"start":0}' });
    mountSprout('Counter', Counter);
    expect(el.dataset.hydrated).toBe('false');
    expect(el.querySelector('button')?.textContent).toBe('count 0');
  });

  it('waits for the grow condition', () => {
    const el = plant({ 'data-sprout': 'Counter', 'data-grow': 'interaction', 'data-props': '{"start":1}' }, 'count 1');
    mountSprout('Counter', Counter);
    expect(el.hasAttribute('data-grown')).toBe(false);
    el.dispatchEvent(new Event('pointerdown'));
    expect(el.hasAttribute('data-grown')).toBe(true);
  });

  it('reports a sprout whose grow throws, and keeps growing the others', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = vanillaSprout('Broken', {
      grow(el, { fail }: { fail: boolean }) {
        if (fail) throw new Error('boom');
        el.dataset.ok = '1';
      },
    });
    const bad = plant({ 'data-sprout': 'Broken', 'data-grow': 'load', 'data-props': '{"fail":true}' });
    const good = plant({ 'data-sprout': 'Broken', 'data-grow': 'load', 'data-props': '{"fail":false}' });
    expect(mountSprout('Broken', Broken)).toBe(2);
    expect(err).toHaveBeenCalledWith(expect.stringMatching(/sprout Broken failed to grow/), expect.any(Error));
    expect(bad.hasAttribute('data-grown')).toBe(false);
    expect(good.dataset.ok).toBe('1');
    err.mockRestore();
  });

  it('can grow a custom element', () => {
    class XGreeting extends HTMLElement {
      connectedCallback() {
        this.textContent = `hello ${this.getAttribute('who')}`;
      }
    }
    const Greeting = vanillaSprout('Greeting', {
      grow(el, { who }: { who: string }) {
        if (!customElements.get('x-greeting')) customElements.define('x-greeting', XGreeting);
        const node = el.ownerDocument.createElement('x-greeting');
        node.setAttribute('who', who);
        el.append(node);
      },
    });
    const el = plant({ 'data-sprout': 'Greeting', 'data-grow': 'load', 'data-ssr': '0', 'data-props': '{"who":"ada"}' });
    mountSprout('Greeting', Greeting);
    expect(el.textContent).toBe('hello ada');
  });
});

describe('sprout adapters', () => {
  it('reports a runtime with no adapter', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exported = Object.assign(() => null, { [SPROUT]: { name: 'Svelteish', runtime: 'svelteish', component: {}, ssr: true, maxPropsBytes: 10 } });
    plant({ 'data-sprout': 'Svelteish', 'data-grow': 'load', 'data-props': '{}' });
    expect(mountSprout('Svelteish', exported)).toBe(0);
    expect(err).toHaveBeenCalledWith(expect.stringMatching(/no browser adapter for runtime "svelteish"/));
    err.mockRestore();
  });

  it('grows other runtimes through a registered adapter', () => {
    const grow = vi.fn();
    registerSproutAdapter('custom-rt', { grow });
    expect(getSproutAdapter('custom-rt')).toBeDefined();
    const component = { kind: 'custom' };
    const exported = Object.assign(() => null, { [SPROUT]: { name: 'Custom', runtime: 'custom-rt', component, ssr: true, maxPropsBytes: 10 } });
    const el = plant({ 'data-sprout': 'Custom', 'data-grow': 'load', 'data-props': '{"a":1}' }, 'server');
    mountSprout('Custom', exported);
    expect(grow).toHaveBeenCalledWith(el, component, { a: 1 }, { name: 'Custom', hydrate: true });
  });

  it('validates adapter registrations', () => {
    expect(() => registerSproutAdapter('Bad Name', { grow() {} })).toThrow(/invalid name/);
    expect(() => registerSproutAdapter('ok', {} as never)).toThrow(/expected \{ grow/);
  });

  it('shares one registry between separately bundled copies', () => {
    const registry = (globalThis as unknown as Record<symbol, Map<string, unknown>>)[Symbol.for('pledgestack.sproutAdapters')];
    expect(registry.get('vanilla')).toBe(getSproutAdapter('vanilla'));
  });
});
