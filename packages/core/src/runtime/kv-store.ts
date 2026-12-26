/**
 * Embedded KV store — persistent key-value storage for the ISR/fetch cache.
 *
 * An in-memory Map with JSON-file persistence: writes are debounced and
 * flushed atomically (temp file + rename). Bounded to 5000 entries.
 */

import { readFile, writeFile, rename } from 'node:fs/promises';

const store = new Map<string, Buffer>();
let storePath: string | null = null;

/** Cap on entries so a long-running process cannot grow without bound. */
const MAX_ENTRIES = 5000;
/** Values above 4 MiB stay in memory but are skipped from the snapshot. */
const VALUE_SNAPSHOT_MAX = 4 * 1024 * 1024;

async function load(): Promise<void> {
  if (!storePath) return;
  try {
    const data = await readFile(storePath);
    const map = JSON.parse(data.toString('utf-8')) as Record<string, number[]>;
    for (const [key, value] of Object.entries(map)) {
      store.set(key, Buffer.from(value));
    }
  } catch {
    // No snapshot yet, or unreadable — start empty.
  }
}

// Serialize flushes so two snapshots never race on the temp file.
let flushChain: Promise<void> = Promise.resolve();

const FLUSH_DEBOUNCE_MS = 50;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
/** A full disk is reported once, and again after a write that worked. */
let flushFailed = false;

/** Flushes to disk atomically (temp file + rename). */
async function flush(): Promise<void> {
  if (!storePath) return;
  const path = storePath;
  const run = async () => {
    const obj: Record<string, number[]> = {};
    for (const [key, value] of store) {
      if (value.length > VALUE_SNAPSHOT_MAX) continue;
      obj[key] = Array.from(value);
    }
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(obj), 'utf-8');
    await rename(tmp, path);
  };
  flushChain = flushChain.then(run, run);
  return flushChain;
}

/** Coalesces rapid mutations into one disk write. */
function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    // Nobody waits for this write: unhandled, its error would end the process.
    // The entries are still in memory; only the snapshot is old.
    flush().then(
      () => { flushFailed = false; },
      (e: unknown) => {
        if (!flushFailed) console.warn(`[pledgestack] could not save the cache to disk, going on without: ${e instanceof Error ? e.message : String(e)}`);
        flushFailed = true;
      },
    );
  }, FLUSH_DEBOUNCE_MS);
}

/** Opens the KV store at the given path (loads the existing snapshot). */
export async function kvOpen(path: string): Promise<void> {
  storePath = path;
  store.clear();
  await load();
}

/** Gets a value by key. */
export async function kvGet(key: string): Promise<Buffer | null> {
  return store.get(key) ?? null;
}

/** Sets a key-value pair. Evicts the oldest entry when full. */
export async function kvSet(key: string, value: Buffer): Promise<void> {
  if (!store.has(key) && store.size >= MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  store.set(key, value);
  scheduleFlush();
}

/** Deletes a key. */
export async function kvDelete(key: string): Promise<void> {
  store.delete(key);
  scheduleFlush();
}

/** Clears all keys. */
export async function kvClear(): Promise<void> {
  store.clear();
  await flush();
}

/** Returns all keys. */
export async function kvKeys(): Promise<string[]> {
  return [...store.keys()];
}

/** Returns the number of keys. */
export async function kvSize(): Promise<number> {
  return store.size;
}

/** Flushes pending writes to disk. */
export async function kvFlush(): Promise<void> {
  await flush();
}
