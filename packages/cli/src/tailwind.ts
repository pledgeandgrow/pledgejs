import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type { PledgeConfig } from 'pledgestack-shared';
import { compileCss } from './styles';

export interface TailwindOptions {
  config: PledgeConfig;
  /** Input CSS file path (relative to rootDir) */
  input?: string;
  /** Output CSS file path (relative to outDir) */
  output?: string;
}

/**
 * Compiles one stylesheet with Tailwind into the build output (the generic
 * `client.css` of bundlers without per-page CSS). PledgePack builds take their
 * CSS from `precompileStyles` instead.
 */
export async function processTailwind(options: TailwindOptions): Promise<string> {
  const { config, input = 'app/globals.css', output = '__pledge__/client.css' } = options;

  const inputPath = join(config.rootDir, input);
  const outputPath = join(config.rootDir, config.outDir, output);

  if (!existsSync(inputPath)) {
    console.warn(`[pledgestack] Tailwind input file not found: ${inputPath}`);
    return '';
  }

  const css = await readFile(inputPath, 'utf-8');

  const compiled = await compileCss(css, inputPath, config.rootDir);
  await mkdir(join(outputPath, '..'), { recursive: true });
  await writeFile(outputPath, compiled);
  console.log(`  ✓ Tailwind: ${input} → ${output}`);
  return compiled;
}

/**
 * ROADMAP goal 11: whether the app itself can resolve `tailwindcss`.
 * `config.tailwind` defaults to true, but scaffolds that do not install
 * Tailwind must not get a generated `tailwind.config.ts` (its
 * `import type … from 'tailwindcss'` made PledgePack log
 * "Can't resolve 'tailwindcss'" on every build).
 */
export function isTailwindInstalled(rootDir: string): boolean {
  // Declared, not merely resolvable: Node resolution walks up past the app
  // root, so a stray ~/node_modules/tailwindcss must not count.
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf-8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    if (!pkg.dependencies?.tailwindcss && !pkg.devDependencies?.tailwindcss) return false;
  } catch {
    return false;
  }
  try {
    createRequire(join(rootDir, 'package.json')).resolve('tailwindcss/package.json');
    return true;
  } catch {
    return false;
  }
}

/**
 * Generates a default Tailwind config if one doesn't exist and Tailwind is
 * installed. Returns whether a config file is present afterwards.
 */
export async function ensureTailwindConfig(rootDir: string): Promise<boolean> {
  const configPath = join(rootDir, 'tailwind.config.ts');

  if (existsSync(configPath)) return true;
  if (!isTailwindInstalled(rootDir)) return false;

  const defaultConfig = `import type { Config } from 'tailwindcss';

export default {
  content: [
    './app/**/*.{ts,tsx,js,jsx}',
    './components/**/*.{ts,tsx,js,jsx}',
  ],
  theme: {
    extend: {},
  },
  plugins: [],
} satisfies Config;
`;

  await writeFile(configPath, defaultConfig);
  console.log('  ✓ Created default tailwind.config.ts');
  return true;
}
