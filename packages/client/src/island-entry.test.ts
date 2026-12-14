// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { island, mountIsland } from './island-entry';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const Counter = island('Counter', function Counter(props: { start: number }) {
  return createElement('button', { type: 'button' }, `count ${props.start}`);
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('islands (ROADMAP-2 goal 103)', () => {
  it('server-renders a marker with JSON props around the component', () => {
    const html = renderToString(createElement(Counter, { start: 3 }));
    expect(html).toContain('<pledge-island data-island="Counter" data-props="{&quot;start&quot;:3}">');
    expect(html).toContain('count 3');
  });

  it('rejects names that could break the selector', () => {
    expect(() => island('a"]', () => null)).toThrow(/invalid name/);
  });

  it('hydrates each instance once with its own props', async () => {
    document.body.innerHTML =
      renderToString(createElement(Counter, { start: 1 })) + renderToString(createElement(Counter, { start: 2 }));
    let n = 0;
    await act(async () => {
      n = mountIsland('Counter', Counter);
    });
    expect(n).toBe(2);
    let again = -1;
    await act(async () => {
      again = mountIsland('Counter', Counter);
    });
    expect(again).toBe(0);
    expect(document.body.textContent).toContain('count 2');
  });

  it('refuses a file whose export names a different island', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(mountIsland('Other', Counter)).toBe(0);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
