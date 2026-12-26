import type { PledgeConfig } from './config';

/**
 * Where the app's middleware may be, relative to the project root and with
 * forward slashes: the first file that exists is the one. With
 * `middlewarePath` it is that file only, and it must exist.
 */
export function middlewareFiles(config: Partial<Pick<PledgeConfig, 'appDir' | 'middlewarePath'>>): string[] {
  if (config.middlewarePath) return [config.middlewarePath.replace(/\\/g, '/').replace(/^\.\//, '')];
  return [`${config.appDir ?? 'app'}/middleware.ts`, `${config.appDir ?? 'app'}/middleware.js`, 'middleware.ts', 'middleware.js'];
}

/** The app's middleware file, relative to the project root, or `null`. Throws when `middlewarePath` names no file. */
export function findMiddlewareFile(config: Partial<Pick<PledgeConfig, 'appDir' | 'middlewarePath'>>, exists: (file: string) => boolean): string | null {
  const file = middlewareFiles(config).find(exists) ?? null;
  if (!file && config.middlewarePath) {
    throw new Error(`[pledgestack] SECURITY: middlewarePath names ${config.middlewarePath}, which does not exist: the app would run without its middleware. Fix the path in pledge.config.ts or remove it.`);
  }
  return file;
}
