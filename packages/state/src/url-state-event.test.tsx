// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useUrlState } from './url-state';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount<T>(useHook: () => T): { current: T } {
  const result = { current: undefined as unknown as T };
  function Probe() {
    result.current = useHook();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<Probe />));
  return result;
}

/** 2026-12-17 audit: the setter fired a synthetic popstate, which routers took for Back/Forward. */
describe('useUrlState', () => {
  it('updates the URL without firing popstate, keeps the hash, and syncs other hooks', () => {
    window.history.replaceState({}, '', '/list#top');
    const onPop = vi.fn();
    window.addEventListener('popstate', onPop);
    const a = mount(() => useUrlState('page', 1));
    const b = mount(() => useUrlState('page', 1));
    act(() => a.current[1](2));
    expect(onPop).not.toHaveBeenCalled();
    expect(window.location.search).toBe('?page=2');
    expect(window.location.hash).toBe('#top');
    expect(b.current[0]).toBe(2);
    window.removeEventListener('popstate', onPop);
  });
});
