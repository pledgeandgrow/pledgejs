// @vitest-environment jsdom
/** PJR-24: the first render uses the default (as on the server); the stored value comes after mount. */
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useCrossTabState } from './cross-tab';
import { useUrlState } from './url-state';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount<T>(useHook: () => T): { renders: T[]; unmount: () => void } {
  const renders: T[] = [];
  function Probe() {
    renders.push(useHook());
    return null;
  }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<Probe />));
  return { renders, unmount: () => act(() => root.unmount()) };
}

afterEach(() => {
  localStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('hydration-safe initial state', () => {
  it('useCrossTabState renders the default first, then the stored value', () => {
    localStorage.setItem('pledgestack-cross-tab:theme', JSON.stringify('dark'));
    const { renders, unmount } = mount(() => useCrossTabState('theme', 'light')[0]);
    expect(renders[0]).toBe('light');
    expect(renders[renders.length - 1]).toBe('dark');
    unmount();
  });

  it('useUrlState renders the default first, then the URL value', () => {
    window.history.replaceState({}, '', '/list?page=3');
    const { renders, unmount } = mount(() => useUrlState('page', 1)[0]);
    expect(renders[0]).toBe(1);
    expect(renders[renders.length - 1]).toBe(3);
    unmount();
  });
});
