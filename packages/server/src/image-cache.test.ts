import { describe, expect, it, vi } from 'vitest';
import { createImageCache } from './image-cache';

const image = (n: number) => Buffer.alloc(n);
describe('createImageCache', () => {
  it('draws once for everyone who asks at the same time, and keeps the result', async () => {
    const cache = createImageCache(1000, 2);
    const draw = vi.fn(async () => image(100));
    const all = await Promise.all(Array.from({ length: 10 }, () => cache.get('a', draw)));
    expect(all.every((b) => b === all[0])).toBe(true);
    await cache.get('a', draw);
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it('draws a few at a time, and says "busy" beyond the waiting line', async () => {
    const cache = createImageCache(1000, 2);
    let now = 0;
    let most = 0;
    const draw = async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 1)); now--; return image(1); };
    const answers = await Promise.all(Array.from({ length: 80 }, (_, i) => cache.get(`k${i}`, draw)));
    expect(most).toBe(2);
    expect(answers.filter((a) => a === 'busy')).toHaveLength(80 - 2 - 64);
    expect(await cache.get('later', draw)).toBeInstanceOf(Buffer);
  });

  it('drops the image unused for longest, and never keeps a failure', async () => {
    const cache = createImageCache(400, 1);
    const drawn: string[] = [];
    const get = (key: string) => cache.get(key, async () => { drawn.push(key); return image(100); });
    for (const key of ['a', 'b', 'c', 'd', 'a', 'e', 'a', 'b']) await get(key);
    expect(drawn).toEqual(['a', 'b', 'c', 'd', 'e', 'b']);
    const fail = vi.fn(async (): Promise<Buffer | null> => { throw new Error('x'); });
    await expect(cache.get('f', fail)).rejects.toThrow('x');
    await expect(cache.get('f', fail)).rejects.toThrow('x');
    expect(await cache.get('g', async () => null)).toBeNull();
  });
});
