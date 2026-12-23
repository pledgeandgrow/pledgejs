/**
 * Keeps drawn images, and keeps drawing from taking the machine over. The
 * size in an image address is the visitor's to choose, so without a limit
 * made-up sizes are free work for whoever asks.
 */
import { envLimit } from './env-limits';

const MAX_WAITING = 64;

export interface ImageCache {
  /** The kept image for `key`, or what `draw` makes. `'busy'` when too many others wait. */
  get(key: string, draw: () => Promise<Buffer | null>): Promise<Buffer | null | 'busy'>;
}

export function createImageCache(maxBytes = envLimit('PLEDGE_IMAGE_CACHE_MB', 64) * 1024 * 1024, atOnce = envLimit('PLEDGE_IMAGE_JOBS', 4)): ImageCache {
  const kept = new Map<string, Buffer>();
  const running = new Map<string, Promise<Buffer | null>>();
  const waiting: Array<() => void> = [];
  let bytes = 0;
  let active = 0;

  const drop = (key: string) => {
    bytes -= kept.get(key)?.byteLength ?? 0;
    kept.delete(key);
  };
  const keep = (key: string, image: Buffer) => {
    // One image may take a quarter at most: it must not push out all others.
    if (image.byteLength > maxBytes / 4) return;
    drop(key);
    kept.set(key, image);
    bytes += image.byteLength;
    while (bytes > maxBytes) drop(kept.keys().next().value as string);
  };

  return {
    async get(key, draw) {
      const known = kept.get(key);
      if (known) {
        // Used again: last in line to be dropped.
        kept.delete(key);
        kept.set(key, known);
        return known;
      }
      const same = running.get(key);
      if (same) return same;
      if (active >= atOnce && waiting.length >= MAX_WAITING) return 'busy';
      const job = (async () => {
        // The one that finishes hands its place on, so `active` never overshoots.
        if (active >= atOnce) await new Promise<void>((resolve) => waiting.push(resolve));
        else active++;
        try {
          const image = await draw();
          if (image) keep(key, image);
          return image;
        } finally {
          running.delete(key);
          const next = waiting.shift();
          if (next) next();
          else active--;
        }
      })();
      running.set(key, job);
      return job;
    },
  };
}

let shared: ImageCache | undefined;
/** The one cache of this process: resized images and drawn cards. */
export const imageCache = (): ImageCache => (shared ??= createImageCache());

export const IMAGE_BUSY = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '2' };
