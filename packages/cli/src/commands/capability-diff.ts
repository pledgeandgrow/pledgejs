/**
 * `pledge audit capabilities`: what each dependency is able to do, and what
 * changed.
 *
 * pledgepack records, for every package and app module in the build, the
 * capabilities its code uses (`capabilities_report` in the route manifest:
 * `fs`, `net`, `net:<host>`, `env`, `process`, `db`, …). This command keeps
 * that record in a file you commit, `pledge-capabilities.lock.json`, and
 * compares:
 *
 *   pledge audit capabilities                 write / update the lock from the last build
 *   pledge audit capabilities --check         fail if the build uses more than the lock records
 *   pledge audit capabilities --diff <ref>    what changed since a git ref (for a pull request)
 *
 * The point is the dependency update that quietly starts doing something
 * new: "`left-pad` 1.3.1 now wants `net` and `fs`". That line shows up in
 * the pull request (`--diff origin/main --markdown`), and `--check` in CI
 * fails until someone reviews it and commits the new lock.
 *
 * The build policy still decides what a package MAY do (PP-CAP-001). This
 * shows what it DOES do, over time, including capabilities that are granted
 * and so pass the build.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const CAPABILITY_LOCK_FILE = 'pledge-capabilities.lock.json';
export const MANIFEST_FILE = '__pledge_ps_manifest.json';

export interface CapabilityLock {
  lockVersion: 1;
  /** Package name (or app module path) → sorted capabilities its code uses. */
  packages: Record<string, string[]>;
}

export interface CapabilityChange {
  name: string;
  /** `package` for a dependency, `module` for app code. */
  kind: 'package' | 'module';
  added: string[];
  removed: string[];
  /** True when the name was not in the base at all. */
  isNew: boolean;
}

export interface CapabilityDiff {
  base: string;
  /** Names that gained at least one capability (new names included). */
  gained: CapabilityChange[];
  /** Names that only lost capabilities, or disappeared. */
  reduced: CapabilityChange[];
}

const CAP_RE = /^[a-z][a-z0-9-]*(:[A-Za-z0-9.*:_/@-]+)?$/;
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|mdx?)$/;

/** App modules are file paths; everything else is a package name. */
export function nameKind(name: string): 'package' | 'module' {
  return SOURCE_EXT.test(name) || name.startsWith('./') || name.startsWith('app/') ? 'module' : 'package';
}

/** Normalises a `capabilities_report` into a lock: sorted names, sorted unique capabilities, empty entries dropped. */
export function capabilityLockFromReport(report: unknown): CapabilityLock {
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('capabilities_report must be an object');
  const packages: Record<string, string[]> = {};
  for (const name of Object.keys(report as Record<string, unknown>).sort()) {
    const caps = (report as Record<string, unknown>)[name];
    if (!Array.isArray(caps) || !caps.every((c) => typeof c === 'string' && CAP_RE.test(c))) {
      throw new Error(`capabilities_report[${JSON.stringify(name).slice(0, 80)}] must be an array of capabilities`);
    }
    const unique = [...new Set(caps as string[])].sort();
    if (unique.length) packages[name] = unique;
  }
  return { lockVersion: 1, packages };
}

export function parseCapabilityLock(text: string): CapabilityLock {
  const raw = JSON.parse(text) as { lockVersion?: unknown; packages?: unknown };
  if (raw.lockVersion !== 1) throw new Error(`${CAPABILITY_LOCK_FILE}: unsupported lockVersion ${JSON.stringify(raw.lockVersion)}`);
  return capabilityLockFromReport(raw.packages);
}

export function serializeCapabilityLock(lock: CapabilityLock): string {
  return `${JSON.stringify(lock, null, 2)}\n`;
}

/** A bare `net` covers every `net:<host>`: moving from one host to any host is a gain, the reverse is not. */
function covered(cap: string, by: readonly string[]): boolean {
  if (by.includes(cap)) return true;
  const colon = cap.indexOf(':');
  return colon > 0 && by.includes(cap.slice(0, colon));
}

/** Pure diff of two locks. */
export function diffCapabilityLocks(base: CapabilityLock, head: CapabilityLock, baseRef = 'base'): CapabilityDiff {
  const gained: CapabilityChange[] = [];
  const reduced: CapabilityChange[] = [];
  const names = [...new Set([...Object.keys(base.packages), ...Object.keys(head.packages)])].sort();
  for (const name of names) {
    const before = base.packages[name] ?? [];
    const after = head.packages[name] ?? [];
    const added = after.filter((c) => !covered(c, before));
    const removed = before.filter((c) => !covered(c, after));
    if (!added.length && !removed.length) continue;
    const change: CapabilityChange = { name, kind: nameKind(name), added, removed, isNew: !(name in base.packages) };
    (added.length ? gained : reduced).push(change);
  }
  return { base: baseRef, gained, reduced };
}

const md = (s: string) => s.replace(/\|/g, '\\|').replace(/`/g, "'");
const caps = (list: string[]) => list.map((c) => `\`${md(c)}\``).join(', ');

/** The diff as a pull-request comment. */
export function formatCapabilityDiffMarkdown(diff: CapabilityDiff, title = 'pledge audit capabilities'): string {
  const out = ['<!-- pledge-capability-diff -->', `### ${title} (against \`${diff.base}\`)`, ''];
  if (!diff.gained.length && !diff.reduced.length) {
    out.push('No dependency or module changed what it can do.', '');
    return out.join('\n');
  }
  const deps = diff.gained.filter((g) => g.kind === 'package');
  if (deps.length) {
    out.push(`**${deps.length} ${deps.length === 1 ? 'dependency can' : 'dependencies can'} now do more.** Review before merging:`, '', '| Package | Newly uses | No longer uses | |', '|---|---|---|---|');
    for (const g of deps) out.push(`| \`${md(g.name)}\` | ${caps(g.added)} | ${g.removed.length ? caps(g.removed) : '—'} | ${g.isNew ? 'new dependency' : 'changed'} |`);
    out.push('');
  }
  const mods = diff.gained.filter((g) => g.kind === 'module');
  if (mods.length) {
    out.push('App code that newly uses a capability:', '');
    for (const g of mods) out.push(`- \`${md(g.name)}\`: ${caps(g.added)}`);
    out.push('');
  }
  if (diff.reduced.length) {
    out.push(`Reduced: ${diff.reduced.map((r) => `\`${md(r.name)}\` (${r.removed.length ? `no longer ${r.removed.map((c) => md(c)).join(', ')}` : 'removed'})`).join('; ')}.`, '');
  }
  return out.join('\n');
}

/** Human-readable diff for the terminal. */
export function formatCapabilityDiff(diff: CapabilityDiff): string {
  if (!diff.gained.length && !diff.reduced.length) return `  ✓ No capability changes against ${diff.base}\n`;
  const out: string[] = [];
  for (const g of diff.gained) out.push(`  + ${g.name}${g.isNew ? ' (new)' : ''} now uses: ${g.added.join(', ')}`);
  for (const r of diff.reduced) out.push(`  - ${r.name} no longer uses: ${r.removed.join(', ') || '(removed)'}`);
  return `${out.join('\n')}\n`;
}

export interface CapabilityCommandOptions {
  check?: boolean;
  diff?: string;
  markdown?: boolean;
  json?: boolean;
  output?: string;
  outDir?: string;
  /** Reads a file at a git ref; injectable for tests. Returns null when the file does not exist there. */
  readAtRef?: (ref: string, file: string) => string | null;
}

function gitShow(rootDir: string): (ref: string, file: string) => string | null {
  return (ref, file) => {
    if (!/^[A-Za-z0-9._/@^~-]+$/.test(ref) || ref.startsWith('-')) throw new Error(`invalid git ref ${JSON.stringify(ref)}`);
    try {
      return execFileSync('git', ['show', `${ref}:${file}`], { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return null;
    }
  };
}

function buildLock(rootDir: string, outDir: string): CapabilityLock {
  const manifestPath = join(rootDir, outDir, MANIFEST_FILE);
  if (!existsSync(manifestPath)) throw new Error(`no ${outDir}/${MANIFEST_FILE}: run \`pledge build\` first`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { capabilities_report?: unknown };
  if (manifest.capabilities_report === undefined) throw new Error(`${MANIFEST_FILE} has no capabilities_report (needs a pledgepack manifest v2 or later)`);
  return capabilityLockFromReport(manifest.capabilities_report);
}

/** `pledge audit capabilities [--check | --diff <ref>] [--markdown] [--json] [--output <file>]`. Returns the exit code. */
export function capabilitiesCommand(rootDirInput: string, opts: CapabilityCommandOptions = {}): number {
  const rootDir = resolve(rootDirInput);
  const lockPath = join(rootDir, CAPABILITY_LOCK_FILE);
  const emit = (text: string) => {
    if (opts.output) writeFileSync(resolve(rootDir, opts.output), text);
    else process.stdout.write(text);
  };
  const render = (diff: CapabilityDiff) => (opts.json ? `${JSON.stringify(diff, null, 2)}\n` : opts.markdown ? `${formatCapabilityDiffMarkdown(diff)}\n` : formatCapabilityDiff(diff));

  try {
    if (opts.diff) {
      // Committed lock at the ref against the lock in the working tree.
      if (!existsSync(lockPath)) throw new Error(`no ${CAPABILITY_LOCK_FILE}: run \`pledge audit capabilities\` after a build and commit it`);
      const baseText = (opts.readAtRef ?? gitShow(rootDir))(opts.diff, CAPABILITY_LOCK_FILE);
      const base = baseText === null ? { lockVersion: 1 as const, packages: {} } : parseCapabilityLock(baseText);
      const diff = diffCapabilityLocks(base, parseCapabilityLock(readFileSync(lockPath, 'utf8')), opts.diff);
      emit(render(diff));
      return 0;
    }
    const current = buildLock(rootDir, opts.outDir ?? '.pledge');
    if (opts.check) {
      if (!existsSync(lockPath)) throw new Error(`no ${CAPABILITY_LOCK_FILE} to check against: run \`pledge audit capabilities\` and commit it`);
      const diff = diffCapabilityLocks(parseCapabilityLock(readFileSync(lockPath, 'utf8')), current, CAPABILITY_LOCK_FILE);
      emit(render(diff));
      if (diff.gained.length) {
        console.error(`  ✖ ${diff.gained.length} package(s) or module(s) use capabilities that ${CAPABILITY_LOCK_FILE} does not record. Review them, then run \`pledge audit capabilities\` and commit the lock.`);
        return 1;
      }
      return 0;
    }
    const previous = existsSync(lockPath) ? parseCapabilityLock(readFileSync(lockPath, 'utf8')) : null;
    writeFileSync(lockPath, serializeCapabilityLock(current));
    console.error(`  ✓ ${CAPABILITY_LOCK_FILE} written (${Object.keys(current.packages).length} entries)`);
    if (previous) process.stderr.write(formatCapabilityDiff(diffCapabilityLocks(previous, current, 'the previous lock')));
    return 0;
  } catch (e) {
    console.error(`  ✖ ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
