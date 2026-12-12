/**
 * `pledgestack/config` — `defineConfig` without the CLI.
 *
 * `import { defineConfig } from 'pledgestack'` loads the CLI barrel (config
 * loader, Tailwind, esbuild…). That is fine for `pledge.config.ts` itself,
 * but app code that imports the config (a session route reading
 * `config.session`, ROADMAP-2 goal 106) then drags the whole CLI into the
 * server bundle, where pledgepack's policy refuses its capabilities. Config
 * files import from here instead; nothing else is loaded.
 */
import type { UserConfig } from 'pledgestack-shared';

export type { UserConfig, PledgeConfig } from 'pledgestack-shared';

/** Identity helper that types a `pledge.config.ts` (same as `defineConfig` from `pledgestack`). */
export function defineConfig(config: UserConfig): UserConfig {
  return config;
}
