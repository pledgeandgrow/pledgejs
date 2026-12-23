import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import type { ModuleLoader } from './module-loader';

/** Modules in the root of `app/` that the server loads by name. */
export type AppModuleName = 'instrumentation' | 'feed' | 'robots' | 'sitemap';

/**
 * Loads `app/<name>.ts`: from source in dev, from the build in production.
 * Null when the app has no such file. A file that exists and does not load
 * throws, so its author hears about it.
 */
export async function loadAppModule(loader: Pick<ModuleLoader, 'load'>, config: PledgeConfig, name: AppModuleName, isDev: boolean): Promise<Record<string, unknown> | null> {
  const base = join(config.rootDir, config.appDir, name);
  const source = ['.ts', '.tsx', '.js', '.mjs'].map((ext) => base + ext).find((file) => existsSync(file));
  const built = !isDev && existsSync(join(config.rootDir, config.outDir, 'server', `${name}.js`));
  if (!source && !built) return null;
  return (await loader.load(source ?? `${base}.ts`)) as unknown as Record<string, unknown>;
}
