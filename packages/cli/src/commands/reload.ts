/**
 * `pledge start --reload`: zero-downtime switching between releases.
 *
 * The supervisor owns the listening socket (node:cluster) and runs the app in
 * workers. When the release pointer changes (`pledge build --release`,
 * `pledge release rollback`) or on SIGHUP, it:
 *
 *   1. verifies the new build against its integrity record, and refuses it
 *      (keeps serving the old one) when anything differs;
 *   2. starts workers on the new build and waits until they listen;
 *   3. only then retires the old workers: they stop accepting connections,
 *      finish the requests in flight, and exit.
 *
 * A new build that crashes on startup never takes traffic: the old workers
 * keep serving. The client's address is preserved (the socket is shared, not
 * proxied), so rate limits and logs are unaffected.
 */

import cluster, { type Worker } from 'node:cluster';
import { watchFile, unwatchFile } from 'node:fs';
import { join } from 'node:path';
import { createImageHelper, IMAGE_HELPER_ENV } from 'pledgestack-server';
import { RELEASE_POINTER, readReleasePointer, writeServingState, type ServingState } from './release';

export interface ReloadOptions {
  rootDir: string;
  /** The build to serve when no release pointer exists. */
  fallbackOutDir: string;
  /** Workers per release (default 1). */
  workers?: number;
  /** The CLI entry and arguments each worker runs (`pledge start …` without --reload). */
  exec: string;
  args: string[];
  /** Node flags for a release's workers (the permission sandbox for its capabilities). */
  execArgvFor(outDir: string): string[];
  /** Integrity check of a build; false refuses it. */
  verify(outDir: string): boolean;
  /** How long new workers have to start listening (default 60 s). */
  startTimeoutMs?: number;
  /** How long retiring workers have to finish requests in flight (default 30 s). */
  drainTimeoutMs?: number;
  log?: Pick<Console, 'log' | 'warn' | 'error'>;
}

export interface ReloadSupervisor {
  /** The release being served. */
  current(): string;
  /** Checks the pointer now (also runs on pointer change and SIGHUP). Resolves to whether a switch happened. */
  check(): Promise<boolean>;
  stop(): Promise<void>;
}

export function startReloadSupervisor(opts: ReloadOptions): Promise<ReloadSupervisor> {
  const log = opts.log ?? console;
  const perRelease = Math.max(1, opts.workers ?? 1);
  const retiring = new Set<Worker>();
  let generation: Worker[] = [];
  let current = '';
  let switching: Promise<boolean> | null = null;
  let stopped = false;

  // The workers' sandbox refuses the native image library: this process has
  // their image work done (see pledgestack-server's image-helper).
  const images = createImageHelper(opts.rootDir);
  const fork = (outDir: string): Worker => {
    const worker = cluster.fork({
      PLEDGE_OUT_DIR: outDir,
      PLEDGE_RELOAD_WORKER: '1',
      PLEDGE_SANDBOXED: '1',
      ...(images ? { [IMAGE_HELPER_ENV]: '1' } : {}),
    });
    images?.serve(worker.process);
    return worker;
  };

  const spawnGeneration = (outDir: string): Promise<Worker[] | null> => {
    cluster.setupPrimary({ exec: opts.exec, args: opts.args, execArgv: opts.execArgvFor(outDir), silent: false });
    const workers = Array.from({ length: perRelease }, () => fork(outDir));
    return new Promise((resolve) => {
      let listening = 0;
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (!ok) for (const w of workers) w.process.kill();
        resolve(ok ? workers : null);
      };
      const timer = setTimeout(() => finish(false), opts.startTimeoutMs ?? 60_000);
      for (const w of workers) {
        w.once('listening', () => { if (++listening === workers.length) finish(true); });
        w.once('exit', () => finish(false));
      }
    });
  };

  const retire = (workers: Worker[]) => {
    for (const w of workers) {
      retiring.add(w);
      const kill = setTimeout(() => w.process.kill(), opts.drainTimeoutMs ?? 30_000);
      w.once('exit', () => { clearTimeout(kill); retiring.delete(w); });
      // The worker stops taking connections, answers what is in flight (and
      // anything sent on an open keep-alive socket) with `Connection: close`,
      // waits out idle keep-alive sockets, runs its shutdown hooks and exits.
      // A worker that does not acknowledge the drain (a custom server
      // without the handler) is disconnected instead.
      let acked = false;
      const onAck = (msg: unknown) => { if ((msg as { type?: unknown } | null)?.type === 'pledge:draining') acked = true; };
      w.on('message', onAck);
      const fallback = setTimeout(() => { if (!acked && w.isConnected()) w.disconnect(); }, 2000);
      w.once('exit', () => { clearTimeout(fallback); w.off('message', onAck); });
      try {
        w.send({ type: 'pledge:drain' });
      } catch {
        clearTimeout(fallback);
        w.disconnect();
      }
    }
  };

  const target = () => readReleasePointer(opts.rootDir)?.outDir ?? opts.fallbackOutDir;

  let servingSince = new Date().toISOString();
  const record = (refused?: ServingState['refused']) => {
    try {
      writeServingState(opts.rootDir, { outDir: current, since: servingSince, pid: process.pid, ...(refused ? { refused } : {}) });
    } catch {
      // Status reporting only; never let it break serving.
    }
  };

  const doCheck = async (): Promise<boolean> => {
    const next = target();
    if (stopped || next === current) return false;
    if (!opts.verify(next)) {
      log.error(`  ✖ Release ${next} failed verification: still serving ${current}`);
      record({ outDir: next, reason: 'verification', at: new Date().toISOString() });
      return false;
    }
    const workers = await spawnGeneration(next);
    if (!workers) {
      log.error(`  ✖ Release ${next} did not start: still serving ${current}`);
      record({ outDir: next, reason: 'startup', at: new Date().toISOString() });
      return false;
    }
    const old = generation;
    generation = workers;
    const from = current;
    current = next;
    servingSince = new Date().toISOString();
    record();
    retire(old);
    log.log(`  ✓ Now serving ${next}${from ? ` (was ${from}; its requests in flight finish first)` : ''}`);
    return true;
  };

  // A pointer change (a new release, a rollback) that arrives while a switch
  // is in flight must not be lost: once the switch completes, the pointer is
  // read again, until what is served is what the pointer names (or the
  // pointed-to release is refused).
  let recheck = false;
  const check = (): Promise<boolean> => {
    if (switching) {
      recheck = true;
      return switching;
    }
    switching = (async () => {
      let switched = false;
      for (;;) {
        recheck = false;
        const did = await doCheck();
        switched ||= did;
        if (stopped) break;
        if (!recheck && !(did && target() !== current)) break;
      }
      return switched;
    })().finally(() => { switching = null; });
    return switching;
  };

  // A worker of the current release that dies is replaced (not a retiring one).
  cluster.on('exit', (w, code, signal) => {
    if (stopped || retiring.has(w) || !generation.includes(w)) return;
    log.warn(`  ⚠ worker ${w.process.pid} exited (${signal ?? code}); starting a replacement`);
    generation = generation.filter((x) => x !== w);
    setTimeout(() => {
      if (stopped) return;
      cluster.setupPrimary({ exec: opts.exec, args: opts.args, execArgv: opts.execArgvFor(current) });
      generation.push(fork(current));
    }, 1000).unref();
  });

  const pointerPath = join(opts.rootDir, RELEASE_POINTER);
  const onPointer = () => void check();
  const onHup = () => void check();

  return (async () => {
    // At boot the selected release may be one a running server refused: serve
    // the previous release instead (when it is good), never a bad one.
    const selected = target();
    const previous = readReleasePointer(opts.rootDir)?.previous;
    let first = selected;
    let refused: ServingState['refused'];
    let workers: Worker[] | null = null;
    for (const candidate of [selected, ...(previous && previous !== selected ? [previous] : [])]) {
      if (!opts.verify(candidate)) {
        refused ??= { outDir: candidate, reason: 'verification', at: new Date().toISOString() };
        log.error(`  ✖ Release ${candidate} failed verification`);
        continue;
      }
      workers = await spawnGeneration(candidate);
      if (workers) {
        first = candidate;
        break;
      }
      refused ??= { outDir: candidate, reason: 'startup', at: new Date().toISOString() };
      log.error(`  ✖ Release ${candidate} did not start`);
    }
    if (!workers) throw new Error(`release ${selected} could not be served${previous ? `, nor the previous one (${previous})` : ''}`);
    if (first !== selected) log.error(`  ⚠ Serving the previous release ${first} instead of the selected ${selected}. Rebuild, or \`pledge release rollback\`.`);
    generation = workers;
    current = first;
    servingSince = new Date().toISOString();
    record(first !== selected ? refused : undefined);
    log.log(`  → Serving ${first}; a new release (pledge build --release) is picked up without downtime`);
    watchFile(pointerPath, { interval: 1000 }, onPointer);
    process.on('SIGHUP', onHup);
    return {
      current: () => current,
      check,
      async stop() {
        stopped = true;
        unwatchFile(pointerPath, onPointer);
        process.off('SIGHUP', onHup);
        const all = [...generation, ...retiring];
        await Promise.all(all.map((w) => new Promise<void>((r) => { if (w.isDead()) return r(); w.once('exit', () => r()); w.process.kill(); })));
      },
    };
  })();
}
