import { describe, expect, it } from 'vitest';
import { makeThenable } from './thenable';

describe('makeThenable', () => {
  it('await settles with the values (regression: it re-adopted itself forever and ran out of memory)', async () => {
    const jar = makeThenable({ theme: 'dark' });
    expect(jar.theme).toBe('dark');
    const awaited = await jar;
    expect(awaited).toEqual({ theme: 'dark' });
    expect(typeof (awaited as Record<string, unknown>).then).toBe('undefined');
  });

  it('then is not enumerable: iterating cookies or headers never sees it', () => {
    const jar = makeThenable({ a: '1', b: '2' });
    expect(Object.keys(jar)).toEqual(['a', 'b']);
    expect(JSON.stringify(jar)).toBe('{"a":"1","b":"2"}');
  });
});
