import { describe, expect, it } from 'vitest';
import { createStore } from './store';

/** 2026-12-17 audit #50: reset() turned array state into a plain object. */
describe('store.reset with array state', () => {
  it('restores an array, not an object copy', () => {
    const initial = [1, 2, 3];
    const store = createStore<number[]>({ initialState: initial });
    store.setState([9]);
    store.reset();
    expect(Array.isArray(store.getState())).toBe(true);
    expect(store.getState()).toEqual([1, 2, 3]);
    expect(store.getState()).not.toBe(initial);
  });
});
