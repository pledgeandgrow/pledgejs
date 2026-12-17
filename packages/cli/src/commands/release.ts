/**
 * Releases: each `pledge build --release` builds into its own folder under
 * `.pledge-releases/`, and a small pointer file (`.pledge-release.json`)
 * names the active one. The pointer is replaced atomically (write, then
 * rename), so a server never sees half a build: `pledge start` serves what
 * the pointer names, and `pledge start --reload` switches to a new release,
 * verified, without dropping a request (see reload.ts).
 *
 * Built files are never edited in place; a hotfix is a new release, and the
 * previous ones stay for an instant rollback (`pledge release rollback`).
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, normalize, relative, sep } from 'node:path';

export const RELEASE_POINTER = '.pledge-release.json';
export const RELEASES_DIR = '.pledge-releases';

export interface ReleasePointer {
  schema: 'pledge-release/v1';
  /** The active build, relative to the app root. */
  outDir: string;
  /** The release before it, for rollback. */
  previous?: string;
  activatedAt: string;
}

/** A build folder given relative to the app root, refused when it leaves the root. */
export function safeOutDir(rootDir: string, outDir: string): string {
  if (!outDir || isAbsolute(outDir)) throw new Error(`release folder must be relative to the app root: ${outDir}`);
  const rel = relative(rootDir, join(rootDir, outDir));
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`release folder leaves the app root: ${outDir}`);
  return normalize(outDir).split(sep).join('/');
}

/** The active release's pointer, or null when there is none (or it is malformed). */
export function readReleasePointer(rootDir: string): ReleasePointer | null {
  try {
    const p = JSON.parse(readFileSync(join(rootDir, RELEASE_POINTER), 'utf8')) as ReleasePointer;
    if (p?.schema !== 'pledge-release/v1' || typeof p.outDir !== 'string') return null;
    return { ...p, outDir: safeOutDir(rootDir, p.outDir) };
  } catch {
    return null;
  }
}

/** A new, unused release folder (relative): `.pledge-releases/<UTC time>-<random>`. */
export function newReleaseOutDir(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${RELEASES_DIR}/${stamp}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Points the app at `outDir`: written to a temporary file, then renamed over the pointer. */
export function activateRelease(rootDir: string, outDir: string, now = new Date()): ReleasePointer {
  const dir = safeOutDir(rootDir, outDir);
  if (!existsSync(join(rootDir, dir))) throw new Error(`no build in ${dir}`);
  const current = readReleasePointer(rootDir);
  const pointer: ReleasePointer = { schema: 'pledge-release/v1', outDir: dir, ...(current && current.outDir !== dir ? { previous: current.outDir } : {}), activatedAt: now.toISOString() };
  const tmp = join(rootDir, `${RELEASE_POINTER}.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(pointer, null, 2)}\n`);
  renameSync(tmp, join(rootDir, RELEASE_POINTER));
  return pointer;
}

/** Switches back to the previous release. */
export function rollbackRelease(rootDir: string): ReleasePointer {
  const current = readReleasePointer(rootDir);
  if (!current?.previous) throw new Error('no previous release to roll back to');
  return activateRelease(rootDir, current.previous);
}

/** Deletes old releases, keeping the newest `keep` plus the active and previous ones. Returns what was removed. */
export function pruneReleases(rootDir: string, keep = 3): string[] {
  const base = join(rootDir, RELEASES_DIR);
  if (!existsSync(base)) return [];
  const pointer = readReleasePointer(rootDir);
  // The served release may be older than both (after refused releases), and
  // a plain `pledge start` keeps serving the release it started on.
  const protectedDirs = new Set([pointer?.outDir, pointer?.previous, ...readAllServingStates(rootDir).map((s) => s.outDir)].filter(Boolean));
  const all = readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().reverse();
  const removed: string[] = [];
  for (const name of all.slice(keep)) {
    const rel = `${RELEASES_DIR}/${name}`;
    if (protectedDirs.has(rel)) continue;
    rmSync(join(base, name), { recursive: true, force: true });
    removed.push(rel);
  }
  return removed;
}

/** `pledge release <status|rollback|prune>`. */
export async function releaseCommand(sub: string | undefined, rootDir = process.cwd()): Promise<number> {
  if (sub === 'rollback') {
    const p = rollbackRelease(rootDir);
    console.log(`  ✓ Active release: ${p.outDir} (a server started with --reload switches within seconds)`);
    return 0;
  }
  if (sub === 'prune') {
    const removed = pruneReleases(rootDir);
    console.log(removed.length ? removed.map((r) => `  - removed ${r}`).join('\n') : '  Nothing to prune.');
    return 0;
  }
  if (sub && sub !== 'status') {
    console.error(`  ✖ Unknown subcommand "release ${sub}" (status, rollback, prune)`);
    return 2;
  }
  const p = readReleasePointer(rootDir);
  if (!p) {
    console.log('  No release yet: build one with `pledge build --release`.');
    return 0;
  }
  console.log(`  Selected: ${p.outDir} (since ${p.activatedAt})${p.previous ? `\n  Previous: ${p.previous}` : ''}`);
  const serving = readServingState(rootDir);
  if (!serving) {
    console.log('  Serving:  no `pledge start --reload` is running here');
    return 0;
  }
  console.log(`  Serving:  ${serving.outDir} (pid ${serving.pid}, since ${serving.since})`);
  if (serving.outDir !== p.outDir) {
    const why = serving.refused?.outDir === p.outDir
      ? (serving.refused.reason === 'verification' ? 'it failed verification' : 'it did not start')
      : 'the switch has not happened yet';
    console.log(`  ⚠ The selected release is not being served: ${why}. Rebuild it, or \`pledge release rollback\`.`);
    return 1;
  }
  return 0;
}

/** What a running `pledge start --reload` serves (it can differ from the selected release). */
export interface ServingState {
  outDir: string;
  since: string;
  pid: number;
  /** The last release it refused, and why. */
  refused?: { outDir: string; reason: 'verification' | 'startup'; at: string };
}

const SERVING_FILE = '.serving.json';
/** Per-process serving files of plain (non-`--reload`) `pledge start` servers. */
const PLAIN_SERVING_RE = /^\.serving-\d+\.json$/;

/**
 * Written by the reload supervisor on start, on every switch and on every
 * refusal (`file` defaults to the supervisor's file; plain servers use
 * their own, see {@link recordPlainServing}).
 */
export function writeServingState(rootDir: string, state: ServingState, file = SERVING_FILE): void {
  const dir = join(rootDir, RELEASES_DIR);
  ensureReleasesDir(rootDir);
  const tmp = join(dir, `${file}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, join(dir, file));
}

/**
 * A plain `pledge start` serving a release records it (pid-checked), so
 * `pledge build --release` pruning never deletes the folder under it. The
 * record is removed when the process exits; one left by a crashed process
 * is ignored (its pid is gone). Returns the cleanup.
 */
export function recordPlainServing(rootDir: string, outDir: string): () => void {
  const file = `.serving-${process.pid}.json`;
  try {
    writeServingState(rootDir, { outDir, since: new Date().toISOString(), pid: process.pid }, file);
  } catch {
    return () => {};
  }
  const cleanup = () => {
    process.off('exit', cleanup);
    try {
      rmSync(join(rootDir, RELEASES_DIR, file), { force: true });
    } catch {
      // best effort
    }
  };
  process.on('exit', cleanup);
  return cleanup;
}

/** Every live serving record: the reload supervisor's and each plain server's. */
export function readAllServingStates(rootDir: string): ServingState[] {
  let names: string[] = [];
  try {
    names = readdirSync(join(rootDir, RELEASES_DIR)).filter((n) => PLAIN_SERVING_RE.test(n));
  } catch {
    return [];
  }
  return [SERVING_FILE, ...names].map((n) => readServingFile(rootDir, n)).filter((s): s is ServingState => s !== null);
}

/** The serving state, or null when there is none or its supervisor is no longer running. */
export function readServingState(rootDir: string): ServingState | null {
  return readServingFile(rootDir, SERVING_FILE);
}

function readServingFile(rootDir: string, file: string): ServingState | null {
  try {
    const s = JSON.parse(readFileSync(join(rootDir, RELEASES_DIR, file), 'utf8')) as ServingState;
    if (typeof s.outDir !== 'string' || !Number.isInteger(s.pid)) return null;
    try {
      process.kill(s.pid, 0);
    } catch (err) {
      // EPERM: it exists but belongs to another user, so it is running.
      if ((err as NodeJS.ErrnoException).code !== 'EPERM') return null;
    }
    return s;
  } catch {
    return null;
  }
}

/**
 * Makes sure the releases folder exists (for a build into a fresh release).
 * The folder ignores itself, so builds are never committed, whatever the
 * app's own .gitignore says.
 */
export function ensureReleasesDir(rootDir: string): void {
  const dir = join(rootDir, RELEASES_DIR);
  mkdirSync(dir, { recursive: true });
  const ignore = join(dir, '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, '# Build output of `pledge build --release`; never committed.\n*\n');
}
