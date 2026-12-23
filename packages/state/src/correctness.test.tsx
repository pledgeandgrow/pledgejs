// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useCrossTabState } from './cross-tab';
import { useFormState } from './form';
import { useOptimisticState } from './optimistic';
import { applySelectorUpdate, createStore } from './store';
import { useUrlState } from './url-state';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const unmounts: Array<() => void> = [];
afterEach(() => { for (const u of unmounts.splice(0)) u(); localStorage.clear(); history.replaceState(null, '', '/'); vi.restoreAllMocks(); });

function mount<T>(useHook: () => T): { readonly current: T; render: () => void } {
  const result = { current: undefined as unknown as T, render: () => act(() => root.render(<Probe n={++n} />)) };
  let n = 0;
  function Probe(_: { n: number }) {
    result.current = useHook();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  result.render();
  unmounts.push(() => act(() => root.unmount()));
  return result;
}

describe('useStore updates', () => {
  it('a list stays a list, and a date or map is replaced, not taken apart', () => {
    const state = { items: ['a', 'b', 'c'], when: new Date(0), tags: new Map([['a', 1]]), user: { name: 'Ada', age: 1 } as { name?: string; age?: number } | null };
    expect(applySelectorUpdate(state, (s) => s.items, ['x'], false).items).toEqual(['x']);
    expect(applySelectorUpdate(state, (s) => s.when, new Date(5), false).when.getTime()).toBe(5);
    expect([...applySelectorUpdate(state, (s) => s.tags, new Map([['b', 2]]), false).tags]).toEqual([['b', 2]]);
    expect(applySelectorUpdate(['a', 'b'], (s) => s, ['z'], true)).toEqual(['z']);
    expect(applySelectorUpdate(state, (s) => s.user, { age: 2 }, false).user).toEqual({ name: 'Ada', age: 2 });
    expect(applySelectorUpdate({ ...state, user: null as typeof state.user }, (s) => s.user, { age: 2 }, false).user).toEqual({ age: 2 });
  });

  it('a listener that throws is reported and the others still run', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = createStore({ initialState: 0 });
    const second = vi.fn();
    store.subscribe(() => { throw new Error('bug'); });
    store.subscribe(second);
    store.setState(1);
    expect(second).toHaveBeenCalled();
    expect(String(error.mock.calls[0][1])).toContain('bug');
  });
});

it('useCrossTabState: clearing in one tab clears the others', () => {
  const tab = mount(() => useCrossTabState('cart', 'empty'));
  act(() => tab.current[1]('full'));
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'pledgestack-cross-tab:cart', newValue: null })); });
  expect(tab.current[0]).toBe('empty');
  act(() => tab.current[1]('full'));
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: null })); });
  expect(tab.current[0]).toBe('empty');
});

it('useUrlState: a number in the address is text where text is expected', () => {
  history.replaceState(null, '', '/?q=2026&page=3');
  expect(mount(() => useUrlState('q', '')).current[0]).toBe('2026');
  expect(mount(() => useUrlState('page', 1)).current[0]).toBe(3);
  const q = mount(() => useUrlState('q', ''));
  act(() => q.current[1]('2027'));
  expect(q.current[0]).toBe('2027');
  expect(mount(() => useUrlState('q', '')).current[0]).toBe('2027');
});

describe('useOptimisticState', () => {
  const deferred = <T,>() => { let resolve!: (v: T) => void; let reject!: (e: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

  it('goes back to the last value the server confirmed, not to the first', async () => {
    const h = mount(() => useOptimisticState(0));
    await act(() => h.current[1](1, async () => 1));
    await act(() => h.current[1](2, async () => { throw new Error('no'); }));
    expect(h.current[0]).toBe(1);
  });

  it('the answer to an earlier change does not overwrite a later one', async () => {
    const h = mount(() => useOptimisticState('a'));
    const first = deferred<string>();
    const second = deferred<string>();
    act(() => { void h.current[1]('b', () => first.promise); void h.current[1]('c', () => second.promise); });
    await act(async () => { first.resolve('b'); await first.promise; });
    expect(h.current[0]).toBe('c');
    await act(async () => { second.reject(new Error('no')); await second.promise.catch(() => undefined); });
    expect(h.current[0]).toBe('b');
  });

  it('shows what was confirmed when the first change succeeds after the second has failed', async () => {
    const h = mount(() => useOptimisticState('a'));
    const first = deferred<string>();
    const second = deferred<string>();
    act(() => { void h.current[1]('b', () => first.promise); void h.current[1]('c', () => second.promise); });
    await act(async () => { second.reject(new Error('no')); await second.promise.catch(() => undefined); });
    expect(h.current[0]).toBe('b'); // the first change is still under way
    await act(async () => { first.resolve('b from the server'); await first.promise; });
    expect(h.current[0]).toBe('b from the server');
  });

  it('an earlier change that is confirmed late does not replace a later one', async () => {
    const h = mount(() => useOptimisticState('a'));
    const first = deferred<string>();
    const second = deferred<string>();
    act(() => { void h.current[1]('b', () => first.promise); void h.current[1]('c', () => second.promise); });
    await act(async () => { second.resolve('c'); await second.promise; });
    expect(h.current[0]).toBe('c');
    await act(async () => { first.resolve('b'); await first.promise; });
    expect(h.current[0]).toBe('c');
  });
});

describe('useFormState', () => {
  it('no errors in the object means valid, and old errors go away', async () => {
    const onSubmit = vi.fn();
    let errors: { a?: string } = { a: 'needed' };
    const h = mount(() => useFormState({ initialValues: { a: '' }, onSubmit, validate: () => errors }));
    await act(() => h.current.handleSubmit());
    expect(onSubmit).not.toHaveBeenCalled();
    errors = {};
    await act(() => h.current.handleSubmit());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(h.current.errors).toEqual({});
  });

  it('a double click submits once', async () => {
    let done!: () => void;
    const onSubmit = vi.fn(() => new Promise<void>((r) => { done = r; }));
    const h = mount(() => useFormState({ initialValues: {}, onSubmit }));
    await act(async () => { void h.current.handleSubmit(); void h.current.handleSubmit(); });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await act(async () => { done(); });
    await act(async () => { void h.current.handleSubmit(); });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
});
