import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { PledgeConfig, UserConfig } from 'pledgestack-shared';
import { knownConfigKeys, resolveConfig, unknownConfigKeys, validateConfig } from 'pledgestack-shared';
import { closest } from './options';

/**
 * Loads the pledge.config.ts or pledge.config.js from the project root.
 * Uses jiti for TypeScript config support at runtime.
 * Falls back to default config if no file is found.
 *
 * #233: Environment-aware config — loads environment-specific overrides
 * (pledge.config.development.ts, pledge.config.production.ts, pledge.config.test.ts)
 * and deep-merges them with the base config.
 */
/** `pledge.egress.json`: hosts approved with `pledge egress --write` (same check as pledgestack-server's reader). */
function readEgressAllowFile(rootDir: string): string[] {
  const path = join(rootDir, 'pledge.egress.json');
  if (!existsSync(path)) return [];
  const doc = JSON.parse(readFileSync(path, 'utf8')) as { allow?: unknown };
  if (!Array.isArray(doc.allow) || !doc.allow.every((h) => typeof h === 'string' && /^[a-z0-9.*-]+(?::\d{1,5})?$/i.test(h))) {
    throw new Error('pledge.egress.json: "allow" must be a list of host names (host or host:port)');
  }
  return doc.allow as string[];
}

export async function loadConfig(rootDir?: string): Promise<PledgeConfig> {
  const root = rootDir ?? process.cwd();
  const baseConfigPaths = [
    join(root, 'pledgestack.config.ts'),
    join(root, 'pledgestack.config.js'),
    join(root, 'pledge.config.ts'),
    join(root, 'pledge.config.js'),
    join(root, 'pledge.config.mjs'),
  ];

  let baseConfig: UserConfig = {};

  // Load base config
  for (const configPath of baseConfigPaths) {
    if (!existsSync(configPath)) continue;

    // The file exists, so a load failure is a real error (syntax error, throwing
    // module, missing import) — surface it instead of silently continuing to an
    // empty default config, which masked config bugs until much later.
    try {
      if (configPath.endsWith('.ts')) {
        const { createJiti } = await import('jiti');
        const jiti = createJiti(import.meta.url);
        const mod = await jiti.import(configPath);
        baseConfig = (mod as { default?: UserConfig }).default ?? (mod as UserConfig);
      } else {
        // A bare `C:\` path is not a valid ESM specifier on Windows.
        const mod = await import(pathToFileURL(configPath).href);
        baseConfig = mod.default ?? mod;
      }
      break;
    } catch (err) {
      throw new Error(`Failed to load config ${configPath}:\n  ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // #233: Load environment-specific override
  const env = detectEnvironment();
  const envConfig = await loadEnvConfig(root, env);

  // Deep merge: base config + environment override
  const mergedConfig = envConfig
    ? deepMergeConfig(baseConfig, envConfig)
    : baseConfig;

  for (const key of unknownConfigKeys(mergedConfig)) {
    const meant = closest(key, knownConfigKeys());
    console.warn(`  ⚠ pledge.config: "${key}" is not a setting, so it does nothing.${meant ? ` Did you mean "${meant}"?` : ''}`);
  }

  const resolved = resolveConfig({ ...mergedConfig, rootDir: root });
  // Hosts approved through `pledge egress --write` (a reviewable file).
  {
    const extra = readEgressAllowFile(root);
    if (extra.length) resolved.egress = { ...resolved.egress, allow: [...new Set([...(resolved.egress?.allow ?? []), ...extra])] };
  }
  // A release build or a reload worker (`pledge build --release`, `pledge
  // start --reload`) names its own build folder, always inside the app root.
  if (process.env.PLEDGE_OUT_DIR) {
    const { safeOutDir } = await import('./commands/release');
    resolved.outDir = safeOutDir(root, process.env.PLEDGE_OUT_DIR);
  }

  // Validate config and throw with helpful error messages if invalid
  const errors = validateConfig(resolved);
  if (errors.length > 0) {
    const msg = errors.map((e) => `  • ${e}`).join('\n');
    throw new Error(`Invalid pledge.config.ts:\n${msg}\n\nEvery setting: https://github.com/pledgeandgrow/pledgejs/blob/main/docs/config.md`);
  }

  return resolved;
}

/**
 * Detects the current environment from NODE_ENV or PLEDGE_ENV.
 */
function detectEnvironment(): 'development' | 'production' | 'test' {
  const env = process.env.PLEDGE_ENV ?? process.env.NODE_ENV ?? 'development';
  if (env === 'production') return 'production';
  if (env === 'test') return 'test';
  return 'development';
}

/**
 * Loads an environment-specific config override file.
 */
async function loadEnvConfig(
  root: string,
  env: 'development' | 'production' | 'test',
): Promise<UserConfig | null> {
  const envPaths = [
    join(root, `pledge.config.${env}.ts`),
    join(root, `pledge.config.${env}.js`),
    join(root, `pledge.config.${env}.mjs`),
    join(root, `pledgestack.config.${env}.ts`),
    join(root, `pledgestack.config.${env}.js`),
  ];

  for (const envPath of envPaths) {
    if (!existsSync(envPath)) continue;

    try {
      if (envPath.endsWith('.ts')) {
        const { createJiti } = await import('jiti');
        const jiti = createJiti(import.meta.url);
        const mod = await jiti.import(envPath);
        return (mod as { default?: UserConfig }).default ?? (mod as UserConfig);
      } else {
        const mod = await import(pathToFileURL(envPath).href);
        return mod.default ?? mod;
      }
    } catch (err) {
      throw new Error(`Failed to load environment config ${envPath}:\n  ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return null;
}

/**
 * Deep merges two UserConfig objects. Environment config takes precedence.
 */
function deepMergeConfig(base: UserConfig, env: UserConfig): UserConfig {
  const result: UserConfig = { ...base };

  for (const key of Object.keys(env) as (keyof UserConfig)[]) {
    const baseVal = base[key];
    const envVal = env[key];

    if (baseVal && envVal && typeof baseVal === 'object' && typeof envVal === 'object' && !Array.isArray(baseVal) && !Array.isArray(envVal)) {
      // Deep merge objects (but not arrays — env replaces)
      (result as Record<string, unknown>)[key] = deepMergeConfig(
        baseVal as UserConfig,
        envVal as UserConfig,
      );
    } else if (envVal !== undefined) {
      // Env value takes precedence (including arrays)
      (result as Record<string, unknown>)[key] = envVal;
    }
  }

  return result;
}
