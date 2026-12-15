/**
 * ROADMAP-2 goal 117: warm the dev SSR path while the bundler starts.
 *
 * `pledge dev` opens its Node server while pledgepack boots (requests wait
 * for it). Meanwhile this registers the dev SSR module hook and makes it
 * transform one tiny generated module, which loads esbuild and starts its
 * service — the slowest part of the first page render. No app code runs.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { devSsrModuleUrl, installDevSsrLoader, type DevSsrLoaderOptions } from './dev-ssr-loader';

/** The generated module's path under the app's `.pledge/` directory. */
export function devWarmupModulePath(rootDir: string): string {
  return join(rootDir, '.pledge', 'dev-warmup.ts');
}

/** Resolves when the hook and its transform are warm; never rejects. */
export async function prewarmDevSsr(rootDir: string, opts: DevSsrLoaderOptions = {}): Promise<boolean> {
  try {
    if (process.env.PLEDGE_DEV_SSR_LOADER === '0' || !installDevSsrLoader(rootDir, opts)) return false;
    const file = devWarmupModulePath(rootDir);
    const source = 'export const warm: number = 1;\n';
    // Written once: an unchanged file does not wake the bundler's watcher.
    if ((await readFile(file, 'utf8').catch(() => '')) !== source) {
      await mkdir(join(rootDir, '.pledge'), { recursive: true });
      await writeFile(file, source, 'utf8');
    }
    await import(devSsrModuleUrl(file));
    return true;
  } catch {
    return false;
  }
}
