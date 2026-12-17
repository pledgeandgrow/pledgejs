import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer, request } from 'node:http';
import { activateRelease, ensureReleasesDir, readAllServingStates, readServingState, recordPlainServing, releaseCommand, newReleaseOutDir, pruneReleases, readReleasePointer, rollbackRelease, safeOutDir, RELEASE_POINTER } from './release';
import { startReloadSupervisor, type ReloadSupervisor } from './reload';

let dirs: string[] = [];
let sup: ReloadSupervisor | null = null;
afterEach(async () => {
  await sup?.stop();
  sup = null;
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'pledge-release-'));
  dirs.push(d);
  return d;
};
const release = (root: string, name: string) => {
  const rel = `.pledge-releases/${name}`;
  mkdirSync(join(root, rel), { recursive: true });
  return rel;
};

describe('release pointer', () => {
  it('activates atomically, remembers the previous release, and rolls back', () => {
    const root = tmp();
    const a = release(root, '20261201T000000Z-a');
    const b = release(root, '20261202T000000Z-b');
    activateRelease(root, a);
    expect(readReleasePointer(root)?.outDir).toBe(a);
    activateRelease(root, b);
    expect(readReleasePointer(root)).toMatchObject({ outDir: b, previous: a });
    expect(rollbackRelease(root)).toMatchObject({ outDir: a, previous: b });
    expect(() => activateRelease(root, '.pledge-releases/missing')).toThrow(/no build/);
  });

  it('refuses folders outside the app root, from the pointer too', () => {
    const root = tmp();
    expect(() => safeOutDir(root, '../elsewhere')).toThrow(/leaves the app root/);
    expect(() => safeOutDir(root, '/etc')).toThrow();
    writeFileSync(join(root, RELEASE_POINTER), JSON.stringify({ schema: 'pledge-release/v1', outDir: '../../x', activatedAt: '' }));
    expect(readReleasePointer(root)).toBeNull();
  });

  it('prunes old releases but never the active or previous one', () => {
    const root = tmp();
    const names = ['20261201T0Z-a', '20261202T0Z-b', '20261203T0Z-c', '20261204T0Z-d', '20261205T0Z-e'];
    const rels = names.map((n) => release(root, n));
    activateRelease(root, rels[0]);
    activateRelease(root, rels[1]);
    expect(pruneReleases(root, 2).sort()).toEqual([rels[2]]);
    expect(existsSync(join(root, rels[0]))).toBe(true);
    expect(newReleaseOutDir(new Date('2026-12-16T10:00:00.000Z'))).toMatch(/^\.pledge-releases\/20261216T100000Z-[a-z0-9]+$/);
  });
});

describe('pledge start --reload', () => {
  const WORKER = `
import { createServer } from 'node:http';
const outDir = process.env.PLEDGE_OUT_DIR;
if (outDir.includes('crash')) process.exit(3);
const port = Number(process.argv[2]);
const server = createServer((req, res) => {
  // Slow requests prove that a switch lets in-flight requests finish.
  setTimeout(() => res.end(outDir), req.url === '/slow' ? 600 : 0);
}).listen(port, '127.0.0.1');
// The drain protocol of a real worker (server/src/node.ts): acknowledge and
// stop accepting; requests in flight are still answered. The worker stays
// up (the supervisor's stop() ends it), so it never exits while the primary
// might still hand it a connection.
process.on('message', (m) => {
  if (m?.type !== 'pledge:drain') return;
  process.send({ type: 'pledge:draining' });
  server.close();
});
`;
  const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });
  // A retiring worker takes connections until it has processed the drain
  // message (cluster schedules round-robin on Linux), so a new release is
  // the one answering a moment after the switch, not at the same instant.
  const servedSoon = async (port: number, want: string) => {
    const deadline = Date.now() + 3000;
    let got = await get(port);
    while (got !== want && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
      got = await get(port);
    }
    return got;
  };
  const get = (port: number, path = '/') => new Promise<string>((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, agent: false }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(b)); }).on('error', reject).end();
  });

  it('switches to a verified release without dropping a request, and refuses a bad or crashing one', async () => {
    const root = tmp();
    writeFileSync(join(root, 'worker.mjs'), WORKER);
    const a = release(root, '20261201T0Z-a');
    const b = release(root, '20261202T0Z-b');
    const tampered = release(root, '20261203T0Z-tampered');
    const crash = release(root, '20261204T0Z-crash');
    activateRelease(root, a);
    const port = await freePort();
    const logs: string[] = [];
    const log = { log: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m) };
    sup = await startReloadSupervisor({
      rootDir: root, fallbackOutDir: '.pledge', exec: join(root, 'worker.mjs'), args: [String(port)],
      execArgvFor: () => [], verify: (d) => !d.includes('tampered'), log, startTimeoutMs: 10_000, drainTimeoutMs: 5_000,
    });
    expect(await get(port)).toBe(a);

    // A request in flight on release a, then the switch to b.
    const slow = get(port, '/slow');
    await new Promise((r) => setTimeout(r, 100));
    activateRelease(root, b);
    expect(await sup.check()).toBe(true);
    expect(await slow).toBe(a);
    expect(await servedSoon(port, b)).toBe(b);
    // Once cut over, every new request goes to b.
    for (let i = 0; i < 5; i++) expect(await get(port)).toBe(b);

    activateRelease(root, tampered);
    expect(await sup.check()).toBe(false);
    expect(await get(port)).toBe(b);

    activateRelease(root, crash);
    expect(await sup.check()).toBe(false);
    expect(await get(port)).toBe(b);
    expect(logs.join('\n')).toMatch(/tampered failed verification[\s\S]*crash did not start/);
    expect(JSON.parse(readFileSync(join(root, RELEASE_POINTER), 'utf8')).outDir).toBe(crash);

    // Status tells what is served, and pruning keeps it although it is
    // neither the selected nor the previous release.
    expect(readServingState(root)).toMatchObject({ outDir: b, pid: process.pid, refused: { outDir: crash, reason: 'startup' } });
    const out: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((m: string) => { out.push(m); });
    try {
      expect(await releaseCommand('status', root)).toBe(1);
    } finally {
      spy.mockRestore();
    }
    expect(out.join('\n')).toMatch(/Serving: +\.pledge-releases\/20261202T0Z-b[\s\S]*did not start/);
    expect(pruneReleases(root, 0)).not.toContain(b);
  }, 60_000);

  it('does not lose a rollback made while a switch is in flight (bug 26)', async () => {
    const root = tmp();
    writeFileSync(join(root, 'worker.mjs'), WORKER);
    const a = release(root, '20261201T0Z-a');
    const b = release(root, '20261202T0Z-b');
    activateRelease(root, a);
    const port = await freePort();
    const log = { log: () => {}, warn: () => {}, error: () => {} };
    sup = await startReloadSupervisor({
      rootDir: root, fallbackOutDir: '.pledge', exec: join(root, 'worker.mjs'), args: [String(port)],
      execArgvFor: () => [], verify: () => true, log, startTimeoutMs: 10_000, drainTimeoutMs: 5_000,
    });
    activateRelease(root, b);
    const inFlight = sup.check();
    // Rolled back to a while the switch to b is still starting workers.
    rollbackRelease(root);
    const again = sup.check();
    await inFlight;
    await again;
    expect(sup.current()).toBe(a);
    expect(await servedSoon(port, a)).toBe(a);
  }, 60_000);

  it('serves the previous release when the selected one fails verification', async () => {
    const root = tmp();
    writeFileSync(join(root, 'worker.mjs'), WORKER);
    const good = release(root, '20261201T0Z-good');
    const tampered = release(root, '20261202T0Z-tampered');
    activateRelease(root, good);
    activateRelease(root, tampered);
    const port = await freePort();
    const logs: string[] = [];
    const log = { log: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m) };
    sup = await startReloadSupervisor({
      rootDir: root, fallbackOutDir: '.pledge', exec: join(root, 'worker.mjs'), args: [String(port)],
      execArgvFor: () => [], verify: (d) => !d.includes('tampered'), log, startTimeoutMs: 10_000, drainTimeoutMs: 5_000,
    });
    expect(await get(port)).toBe(good);
    expect(logs.join('\n')).toMatch(/Serving the previous release/);
    expect(readServingState(root)).toMatchObject({ outDir: good, refused: { outDir: tampered, reason: 'verification' } });
  }, 60_000);
});

describe('plain pledge start serving a release (bug 27)', () => {
  it('protects the served release from pruning and drops the record on cleanup', () => {
    const root = tmp();
    const names = ['20261201T0Z-a', '20261202T0Z-b', '20261203T0Z-c', '20261204T0Z-d'];
    const rels = names.map((n) => release(root, n));
    activateRelease(root, rels[0]);
    const cleanup = recordPlainServing(root, rels[0]);
    activateRelease(root, rels[2]);
    activateRelease(root, rels[3]);
    // a is neither the active nor the previous release, but is being served.
    expect(readAllServingStates(root).map((s) => s.outDir)).toContain(rels[0]);
    expect(pruneReleases(root, 0)).toEqual([rels[1]]);
    expect(existsSync(join(root, rels[0]))).toBe(true);
    // The supervisor's status file is untouched by plain servers.
    expect(readServingState(root)).toBeNull();
    cleanup();
    expect(readAllServingStates(root)).toEqual([]);
    expect(pruneReleases(root, 0)).toEqual([rels[0]]);
  });

  it('ignores a record left by a process that is gone', () => {
    const root = tmp();
    const a = release(root, '20261201T0Z-a');
    release(root, '20261202T0Z-b');
    release(root, '20261203T0Z-c');
    activateRelease(root, '.pledge-releases/20261203T0Z-c');
    writeFileSync(join(root, '.pledge-releases', '.serving-999999999.json'), JSON.stringify({ outDir: a, since: '', pid: 999999999 }));
    expect(pruneReleases(root, 0)).toContain(a);
  });
});

describe('releases folder', () => {
  it('ignores itself in git and survives pruning', () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-rel-ignore-'));
    ensureReleasesDir(root);
    const ignore = join(root, '.pledge-releases', '.gitignore');
    expect(readFileSync(ignore, 'utf8')).toMatch(/^\*$/m);
    pruneReleases(root, 0);
    expect(existsSync(ignore)).toBe(true);
  });
});
