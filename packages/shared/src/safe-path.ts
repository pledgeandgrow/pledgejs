/**
 * `SafePath` — a filesystem path proven to stay inside a root directory
 * (ROADMAP goal 37, VISION "typed strings").
 *
 * Static serving, upload handling and storage helpers take a `SafePath`, not
 * a `string`. `safePath(root, userPath)` is the only way to mint one; it
 * rejects:
 *
 * - NUL bytes,
 * - absolute paths (`/etc/passwd`, `C:\x`, `\\server\share`) and drive letters,
 * - any `..` segment (with `/` or `\` separators),
 * - and, when the target (or its nearest existing ancestor) exists, symlinks
 *   whose real path leaves the root's real path.
 *
 * Server-only: imports `node:fs` and `node:path`.
 */

import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve, sep, win32, posix } from 'node:path';

declare const SAFE_PATH: unique symbol;

/** An absolute path contained in a root directory. Mint with `safePath()`. */
export type SafePath = string & { readonly [SAFE_PATH]: true };

/** Thrown by `safePath()` for a path that would escape its root. */
export class PathEscapeError extends Error {
  readonly status = 403;
  constructor(readonly userPath: string, readonly reason: string) {
    super(`Path rejected (${reason})`);
    this.name = 'PathEscapeError';
  }
}

function isInside(root: string, target: string): boolean {
  if (target === root) return true;
  const prefix = root.endsWith(sep) ? root : root + sep;
  return process.platform === 'win32'
    ? target.toLowerCase().startsWith(prefix.toLowerCase())
    : target.startsWith(prefix);
}

/** Nearest existing ancestor of `p` (inclusive), or null. */
function nearestExisting(p: string): string | null {
  let cur = p;
  for (;;) {
    if (existsSync(cur)) return cur;
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/**
 * Resolves `userPath` inside `root` or throws `PathEscapeError`. The result is
 * an absolute, normalized path; `userPath === ''` yields the root itself.
 */
export function safePath(root: string, userPath: string): SafePath {
  if (typeof root !== 'string' || root.length === 0) throw new TypeError('safePath: root must be a non-empty string');
  if (typeof userPath !== 'string') throw new PathEscapeError(String(userPath), 'not a string');
  if (userPath.includes('\0') || root.includes('\0')) throw new PathEscapeError(userPath, 'NUL byte');
  if (isAbsolute(userPath) || win32.isAbsolute(userPath) || posix.isAbsolute(userPath)) {
    throw new PathEscapeError(userPath, 'absolute path');
  }
  if (/^[A-Za-z]:/.test(userPath)) throw new PathEscapeError(userPath, 'drive letter');
  if (userPath.split(/[\\/]/).some((seg) => seg === '..')) throw new PathEscapeError(userPath, 'parent segment');

  const rootAbs = resolve(root);
  // On POSIX a backslash is a filename character, not a separator; it was
  // already screened for ".." above, so resolving it verbatim is safe.
  const target = resolve(rootAbs, userPath);
  if (!isInside(rootAbs, target)) throw new PathEscapeError(userPath, 'outside root');

  // Symlink escape: compare real paths of the nearest existing ancestor.
  if (existsSync(rootAbs)) {
    const realRoot = realpathSync(rootAbs);
    const existing = nearestExisting(target);
    if (existing) {
      const realExisting = realpathSync(existing);
      if (!isInside(realRoot, realExisting)) throw new PathEscapeError(userPath, 'symlink escapes root');
    }
  }
  return target as SafePath;
}

/** `safePath` that returns `null` instead of throwing. */
export function trySafePath(root: string, userPath: string): SafePath | null {
  try {
    return safePath(root, userPath);
  } catch (err) {
    if (err instanceof PathEscapeError) return null;
    throw err;
  }
}

/**
 * Escape hatch: trust `path` as contained (e.g. a path the framework built
 * from its own config). Listed by `pledge audit`; needs a `// SAFETY:` comment.
 */
export function unsafePath(path: string, justification: string): SafePath {
  if (typeof justification !== 'string' || justification.trim().length === 0) {
    throw new TypeError('unsafePath: a non-empty justification is required');
  }
  return resolve(path) as SafePath;
}
