/** A cache snapshot that cannot be written must not take the server down. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { kvFlush, kvGet, kvOpen, kvSet } from './kv-store';

const dir = mkdtempSync(join(tmpdir(), 'pledge-kv-'));
afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

describe('kv store: a snapshot that cannot be written', () => {
  it('warns once, keeps the entries and leaves no unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await kvOpen(join(dir, 'no', 'such', 'folder', 'kv.json'));
      await kvSet('a', Buffer.from('1'));
      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1), { timeout: 4000 });
      expect(String(warn.mock.calls[0])).toMatch(/could not save the cache to disk.*ENOENT/);
      await kvSet('b', Buffer.from('2'));
      await new Promise((r) => setTimeout(r, 200));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(unhandled).not.toHaveBeenCalled();
      expect((await kvGet('a'))?.toString()).toBe('1');
      // Whoever does wait for the write is told.
      await expect(kvFlush()).rejects.toThrow('ENOENT');
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
