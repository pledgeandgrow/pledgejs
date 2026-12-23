/**
 * Writing under the sandbox. `pledge start` runs Node under its permission
 * model: the app writes only where a capability says so, for example
 * `fs:write:./data`. Node's own message ("Access to this API has been
 * restricted. Use --allow-fs-write …") names a flag the reader never set, so
 * everything in the kit that writes files says which grant is missing.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

const slashes = (p: string) => p.replace(/\\/g, '/');

/** The capability that allows writing in `folder`, spelled for `pledge.config.ts`; null for the app's own root. */
export function writeGrant(folder: string, root = process.cwd()): string | null {
  const full = resolve(root, folder);
  const inApp = slashes(relative(root, full));
  if (inApp === '') return null;
  return `fs:write:${inApp.startsWith('..') || isAbsolute(inApp) ? slashes(full) : `./${inApp}`}`;
}

/** Thrown when the sandbox of `pledge start` refuses a write. The message names the grant to add. */
export class WriteAccessError extends Error {
  constructor(readonly folder: string, readonly grant: string | null, cause: unknown) {
    super(
      `The sandbox of pledge start refuses to write in ${JSON.stringify(slashes(folder))}. ` +
        (grant
          ? `In pledge.config.ts, add '${grant}' to capabilities.defaultApp, then build again.`
          : 'That is the folder of the app itself: keep the file in a folder of its own, such as data/, and allow that one with \'fs:write:./data\' in capabilities.defaultApp of pledge.config.ts, then build again.'),
      { cause },
    );
    this.name = 'WriteAccessError';
  }
}

/** Refused by Node's permission model, or by the OS sandbox (`pledge start --sandbox`), which answers like a read-only disk. */
function refusedBySandbox(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code;
  if (code === 'ERR_ACCESS_DENIED') return true;
  return process.env.PLEDGE_OS_SANDBOXED === '1' && (code === 'EACCES' || code === 'EROFS' || code === 'EPERM');
}

/** Runs `write`, which writes in `folder`, and explains a refusal of the sandbox. */
export async function withWriteAccess<T>(folder: string, write: () => T | Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (e) {
    throw explained(folder, e);
  }
}

/** `withWriteAccess` for code that cannot wait. */
export function withWriteAccessSync<T>(folder: string, write: () => T): T {
  try {
    return write();
  } catch (e) {
    throw explained(folder, e);
  }
}

function explained(folder: string, e: unknown): unknown {
  return refusedBySandbox(e) ? new WriteAccessError(folder, writeGrant(folder), e) : e;
}

/** Makes `folder` unless it is there: making one that exists needs the right to write it, and a read-only database does not. */
export function ensureFolder(folder: string): void {
  if (!existsSync(folder)) mkdirSync(folder, { recursive: true });
}
