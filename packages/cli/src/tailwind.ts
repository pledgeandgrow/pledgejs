import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type { PledgeConfig } from 'pledgestack-shared';
import type { AcceptedPlugin } from 'postcss';

export interface TailwindOptions {
  config: PledgeConfig;
  /** Input CSS file path (relative to rootDir) */
  input?: string;
  /** Output CSS file path (relative to outDir) */
  output?: string;
}

/**
 * Processes CSS through the Tailwind CSS + PostCSS pipeline.
 * In production, this compiles Tailwind classes and runs PostCSS plugins.
 * In dev, it runs on-demand with watch mode support.
 *
 * This is a JavaScript implementation that uses the Tailwind CSS
 * and PostCSS APIs directly. In production, pledge (PledgePack) handles
 * this as part of the bundling pipeline.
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

  // Try to use the Tailwind CSS v4+ API (if available)
  try {
    const tailwind = await import('@tailwindcss/postcss');
    const postcss = await import('postcss');

    const plugins: AcceptedPlugin[] = [
      tailwind.default() as AcceptedPlugin,
      // Autoprefixer for vendor prefixes
      ...(await tryLoadAutoprefixer()),
    ];

    const result = await postcss.default(plugins).process(css, {
      from: inputPath,
      to: outputPath,
    });

    await mkdir(join(outputPath, '..'), { recursive: true });
    await writeFile(outputPath, result.css);

    if (result.map) {
      await writeFile(`${outputPath}.map`, result.map.toString());
    }

    console.log(`  ✓ Tailwind: ${input} → ${output}`);
    return result.css;
  } catch {
    // Tailwind not installed — pass through CSS as-is
    console.warn('[pledgestack] Tailwind CSS not available, passing CSS through unchanged.');
    await mkdir(join(outputPath, '..'), { recursive: true });
    await writeFile(outputPath, css);
    return css;
  }
}

/**
 * Attempts to load autoprefixer from the project's dependencies.
 */
async function tryLoadAutoprefixer(): Promise<AcceptedPlugin[]> {
  try {
    const autoprefixer = await import('autoprefixer');
    return [autoprefixer.default as AcceptedPlugin];
  } catch {
    return [];
  }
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
