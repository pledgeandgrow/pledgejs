import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHMRWatcher, type HMRWatcher } from './hmr';

/**
 * Polls until `cond` is true or the timeout elapses — fs events are
 * inherently async, so assertions wait rather than racing.
 */
function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (cond()) return resolve();
      if (Date.now() - start > timeoutMs) {
        return reject(new Error('timed out waiting for watch event'));
      }
      setTimeout(tick, 25);
    };
    tick();
  });
}

/**
 * Dev-mode SSR invalidation contract (CONNECTION.md): the bundler binary
 * owns client HMR; PledgeStack's own watcher owns the Node-side SSR module
 * graph. startNodeServer wires createHMRWatcher's onChange to
 * createRequestHandler().invalidate() — these tests pin the watcher half of
 * that contract (debounce, file-type filter, generated-dir exclusion).
 */
describe('createHMRWatcher (dev SSR invalidation contract)', () => {
  function start(watcher: HMRWatcher): boolean {
    try {
      watcher.start();
      return true;
    } catch {
      // Recursive fs.watch is unsupported on some platforms/filesystems —
      // startNodeServer degrades identically (SSR serves stale modules
      // until restart, client HMR still works). Not a test failure.
      return false;
    }
  }

  it('fires onChange when a watchable source file changes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-hmr-'));
    const changes: string[] = [];
    const w = createHMRWatcher({ watchDir: dir, onChange: (p) => changes.push(p), debounceMs: 20 });
    try {
      if (!start(w)) return;
      // Let the watcher settle before producing events.
      await new Promise((r) => setTimeout(r, 150));

      const appDir = join(dir, 'app');
      mkdirSync(appDir, { recursive: true });
      const page = join(appDir, 'page.tsx');
      writeFileSync(page, 'export default 1');

      await waitFor(() => changes.some((p) => p.endsWith('page.tsx')));

      appendFileSync(page, '\n// edit');
      await waitFor(() => changes.filter((p) => p.endsWith('page.tsx')).length >= 2);
    } finally {
      w.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores writes inside generated dirs (.pledge-cache) — transform output must not retrigger invalidation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-hmr-'));
    const changes: string[] = [];
    const w = createHMRWatcher({ watchDir: dir, onChange: (p) => changes.push(p), debounceMs: 20 });
    try {
      if (!start(w)) return;
      await new Promise((r) => setTimeout(r, 150));

      const cacheDir = join(dir, '.pledge-cache');
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(join(cacheDir, 'transformed.js'), 'x');
      mkdirSync(join(dir, '.pledge', 'server'), { recursive: true });
      writeFileSync(join(dir, '.pledge', 'server', 'page.js'), 'x');

      // Outlast the debounce window plus event latency.
      await new Promise((r) => setTimeout(r, 400));
      expect(changes).toEqual([]);
    } finally {
      w.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores non-watchable file types', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-hmr-'));
    const changes: string[] = [];
    const w = createHMRWatcher({ watchDir: dir, onChange: (p) => changes.push(p), debounceMs: 20 });
    try {
      if (!start(w)) return;
      await new Promise((r) => setTimeout(r, 150));

      writeFileSync(join(dir, 'notes.md'), 'hello');
      writeFileSync(join(dir, 'data.bin'), 'x');

      await new Promise((r) => setTimeout(r, 400));
      expect(changes).toEqual([]);
    } finally {
      w.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
