/**
 * Deploy adapters for PledgeJS.
 *
 * One-command deploy to Vercel (with the app's server, when the CLI has put it
 * into `.vercel/output`), or of the static site (`<outDir>/static`) to
 * Cloudflare Pages and Netlify. `refuseServerParts` in the CLI refuses an app
 * that needs a server there.
 * Wraps `pledge build` + platform-specific upload in a single `pledge deploy` call.
 *
 * Usage:
 *   pledge deploy              # auto-detect platform, or use config.deploy.target
 *   pledge deploy --target cloudflare
 *   pledge deploy --target vercel
 *   pledge deploy --dry-run     # build only, don't upload
 */

import { cpSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DeployTarget = 'cloudflare' | 'vercel' | 'netlify' | 'auto';

export interface DeployOptions {
  /** Target platform (default: 'auto' — detect from config or lockfile) */
  target?: DeployTarget;
  /** Dry run — build and validate without uploading (default: false) */
  dryRun?: boolean;
  /** Project name override (default: package.json name or directory name) */
  project?: string;
  /** Production branch (default: 'main') */
  branch?: string;
  /** Verbose output (default: false) */
  verbose?: boolean;
  /**
   * Runs after the deploy build and before the upload, against the output
   * that will actually ship (SBOM signature verification, pages that need a server). Throwing
   * aborts the deploy with `success: false`.
   */
  afterBuild?: () => void | Promise<void>;
  /**
   * `afterBuild` has written `.vercel/output` itself, with a server function
   * (`pledge deploy` does). Otherwise the static site is laid out there.
   */
  vercelOutputReady?: boolean;
}

export interface DeployResult {
  success: boolean;
  target: DeployTarget;
  url?: string;
  message: string;
  durationMs: number;
}

export interface DeployAdapter {
  /** Platform name */
  name: string;
  /** Detect if this platform is configured (e.g. wrangler.toml exists) */
  detect(config: PledgeConfig): boolean;
  /** Deploy the build output to the platform */
  deploy(config: PledgeConfig, options: DeployOptions): Promise<DeployResult>;
  /** Generate the platform config file (wrangler.toml, vercel.json, netlify.toml) */
  generateConfig(config: PledgeConfig): string;
}

/**
 * Project/site/branch names are interpolated into a shell command line
 * (`npx wrangler ... --branch="..."`). Branch names in particular come from
 * CI (attacker-controlled on pull requests), so only a conservative allowlist
 * of characters is accepted.
 */
const SAFE_ARG = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/;

function validateDeployArgs(config: PledgeConfig, options: DeployOptions): string | null {
  const project = options.project ?? config.rootDir.split(/[\\/]/).pop() ?? 'pledgestack-app';
  if (!SAFE_ARG.test(project)) {
    return `Invalid project name "${project}": use letters, digits, ".", "_", "-" (pass --project to override)`;
  }
  if (options.branch !== undefined && !SAFE_ARG.test(options.branch)) {
    return `Invalid branch name "${options.branch}": use letters, digits, ".", "_", "-", "/"`;
  }
  // outDir reaches the deploy command line too.
  if (config.outDir !== undefined && !SAFE_ARG.test(config.outDir.replace(/\\/g, '/'))) {
    return `Invalid outDir "${config.outDir}" for deploy: use a relative path of letters, digits, ".", "_", "-", "/"`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Cloudflare Pages Adapter
// ---------------------------------------------------------------------------

export const cloudflareAdapter: DeployAdapter = {
  name: 'cloudflare',

  detect(config) {
    return (
      existsSync(join(config.rootDir, 'wrangler.toml')) ||
      existsSync(join(config.rootDir, 'wrangler.jsonc')) ||
      config.pledgepack?.edge?.target === 'cloudflare'
    );
  },

  generateConfig(config) {
    const outDir = config.outDir ?? '.pledge';
    return `name = "${config.rootDir.split(/[\\/]/).pop() ?? 'pledgestack-app'}"
compatibility_date = "2024-09-23"
pages_build_output_dir = "${outDir}/static"
`;
  },

  async deploy(config, options) {
    const start = Date.now();
    const argError = validateDeployArgs(config, options);
    if (argError) return { success: false, target: 'cloudflare', message: argError, durationMs: Date.now() - start };
    // `pledge build` stages the publishable site in <outDir>/static
    // (pages, client assets, public/); the output root holds server code.
    const outDir = join(config.rootDir, config.outDir ?? '.pledge', 'static');
    const projectName = options.project ?? config.rootDir.split(/[\\/]/).pop() ?? 'pledgestack-app';

    // Ensure wrangler.toml exists
    const wranglerPath = join(config.rootDir, 'wrangler.toml');
    if (!existsSync(wranglerPath)) {
      console.log('  → Generating wrangler.toml...');
      writeFileSync(wranglerPath, this.generateConfig(config));
      console.log('  ✓ wrangler.toml generated');
    }

    if (options.dryRun) {
      return {
        success: true,
        target: 'cloudflare',
        message: `Dry run: would deploy ${outDir} to Cloudflare Pages project "${projectName}"`,
        durationMs: Date.now() - start,
      };
    }

    // Run wrangler pages deploy
    console.log(`  → Deploying to Cloudflare Pages (project: ${projectName})...`);

    const { execSync } = await import('node:child_process');
    try {
      const cmd = `npx wrangler pages deploy "${outDir}" --project-name="${projectName}"${options.branch ? ` --branch="${options.branch}"` : ''}`;
      if (options.verbose) console.log(`  $ ${cmd}`);

      const output = execSync(cmd, {
        cwd: config.rootDir,
        stdio: 'pipe',
        encoding: 'utf-8',
        env: deployEnv(['CLOUDFLARE', 'CF_'], { CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID ?? '' }),
      });

      // Extract the deployment URL from wrangler output
      const urlMatch = output.match(/https:\/\/[^\s]+\.pages\.dev/);
      const url = urlMatch ? urlMatch[0] : undefined;

      console.log(`  ✓ Deployed to Cloudflare Pages${url ? `: ${url}` : ''}`);

      return {
        success: true,
        target: 'cloudflare',
        url,
        message: `Deployed to Cloudflare Pages project "${projectName}"`,
        durationMs: Date.now() - start,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        target: 'cloudflare',
        message: `Cloudflare deploy failed: ${message}`,
        durationMs: Date.now() - start,
      };
    }
  },
};

/**
 * SECURITY-100 G-65: deploy children get a filtered environment — never the
 * full `process.env`, which would hand every app secret (DATABASE_URL,
 * session keys, third-party tokens) to the provider CLI and anything it
 * logs or spawns. Only base PATH/HOME plumbing plus the named prefixes.
 */
export function deployEnv(prefixes: string[], extra: Record<string, string | undefined> = {}): Record<string, string> {
  const BASE = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'HOME', 'USERPROFILE', 'TMP', 'TEMP', 'TMPDIR', 'SHELL', 'TERM', 'LANG', 'LC_ALL', 'NPM_CONFIG_USERCONFIG', 'NPM_CONFIG_CACHE'];
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (BASE.includes(key.toUpperCase()) || prefixes.some((p) => key.toUpperCase().startsWith(p))) {
      out[key] = value;
    }
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Vercel Adapter
// ---------------------------------------------------------------------------

/**
 * Lays the static site out as Vercel's Build Output API wants it
 * (`.vercel/output`), so `vercel deploy --prebuilt` uploads the files that
 * were built and checked here instead of building the source again.
 */
export function writeVercelOutput(config: PledgeConfig): string {
  const from = join(config.rootDir, config.outDir ?? '.pledge', 'static');
  const output = join(config.rootDir, '.vercel', 'output');
  rmSync(output, { recursive: true, force: true });
  cpSync(from, join(output, 'static'), { recursive: true });
  const pages = (readdirSync(from, { recursive: true }) as string[])
    .map((file) => file.replace(/\\/g, '/'))
    .filter((file) => file.endsWith('.html') && !/(^|\/)index\.html$/.test(file));
  writeFileSync(join(output, 'config.json'), JSON.stringify({
    version: 3,
    routes: [{ handle: 'filesystem' }, ...(pages.includes('404.html') ? [{ src: '/.*', status: 404, dest: '/404.html' }] : [])],
    overrides: Object.fromEntries(pages.filter((file) => file !== '404.html').map((file) => [file, { path: file.slice(0, -'.html'.length) }])),
  }, null, 2));
  return output;
}

export const vercelAdapter: DeployAdapter = {
  name: 'vercel',

  detect(config) {
    return (
      existsSync(join(config.rootDir, 'vercel.json')) ||
      config.pledgepack?.edge?.target === 'vercel'
    );
  },

  generateConfig() {
    return JSON.stringify({
      // On Vercel the build writes `.vercel/output` (pages, files, server).
      buildCommand: 'pledge build',
      framework: null,
    }, null, 2);
  },

  async deploy(config, options) {
    const start = Date.now();
    const argError = validateDeployArgs(config, options);
    if (argError) return { success: false, target: 'vercel', message: argError, durationMs: Date.now() - start };

    if (options.dryRun) {
      return {
        success: true,
        target: 'vercel',
        message: `Dry run: would deploy ${options.vercelOutputReady ? '.vercel/output' : 'the static site'} to Vercel`,
        durationMs: Date.now() - start,
      };
    }

    const { execSync } = await import('node:child_process');
    try {
      const projectName = options.project ?? config.rootDir.split(/[\\/]/).pop() ?? 'pledgestack-app';
      console.log(`  → Deploying to Vercel (project: ${projectName})...`);
      if (!options.vercelOutputReady) writeVercelOutput(config);
      // A folder linked to a project keeps it, unless --project names another.
      const linked = !options.project && existsSync(join(config.rootDir, '.vercel', 'project.json'));
      const projectFlag = linked ? '' : ` --project="${projectName}" --create-if-missing`;
      const output = execSync(`npx vercel deploy --prebuilt --prod --yes${projectFlag}`, {
        cwd: config.rootDir,
        stdio: 'pipe',
        encoding: 'utf-8',
        env: deployEnv(['VERCEL']),
      });

      const urlMatch = output.match(/https:\/\/[^\s]+\.vercel\.app/);
      const url = urlMatch ? urlMatch[0] : undefined;
      console.log(`  ✓ Deployed to Vercel (project: ${projectName})${url ? `: ${url}` : ''}`);

      return {
        success: true,
        target: 'vercel',
        url,
        message: `Deployed to Vercel project "${projectName}"`,
        durationMs: Date.now() - start,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        target: 'vercel',
        message: `Vercel deploy failed: ${message}`,
        durationMs: Date.now() - start,
      };
    }
  },
};

// ---------------------------------------------------------------------------
// Netlify Adapter
// ---------------------------------------------------------------------------

export const netlifyAdapter: DeployAdapter = {
  name: 'netlify',

  detect(config) {
    return (
      existsSync(join(config.rootDir, 'netlify.toml')) ||
      config.pledgepack?.edge?.target === 'netlify'
    );
  },

  generateConfig(config) {
    const outDir = config.outDir ?? '.pledge';
    return `[build]
command = "pledge build"
publish = "${outDir}/static"

[build.environment]
NODE_VERSION = "22"
`;
  },

  async deploy(config, options) {
    const start = Date.now();
    const argError = validateDeployArgs(config, options);
    if (argError) return { success: false, target: 'netlify', message: argError, durationMs: Date.now() - start };

    if (options.dryRun) {
      return {
        success: true,
        target: 'netlify',
        message: 'Dry run: would deploy to Netlify',
        durationMs: Date.now() - start,
      };
    }

    const { execSync } = await import('node:child_process');
    try {
      const projectName = options.project ?? config.rootDir.split(/[\\/]/).pop() ?? 'pledgestack-app';
      console.log(`  → Deploying to Netlify (site: ${projectName})...`);
      const linked = !options.project && existsSync(join(config.rootDir, '.netlify', 'state.json'));
      const siteFlag = linked ? '' : ` --site="${projectName}"`;
      const dir = join(config.outDir ?? '.pledge', 'static').replace(/\\/g, '/');
      const output = execSync(`npx netlify deploy --prod --no-build --dir="${dir}"${siteFlag}`, {
        cwd: config.rootDir,
        stdio: 'pipe',
        encoding: 'utf-8',
        env: deployEnv(['NETLIFY']),
      });

      const urlMatch = output.match(/https:\/\/[^\s]+\.netlify\.app/);
      const url = urlMatch ? urlMatch[0] : undefined;
      console.log(`  ✓ Deployed to Netlify (site: ${projectName})${url ? `: ${url}` : ''}`);

      return {
        success: true,
        target: 'netlify',
        url,
        message: `Deployed to Netlify site "${projectName}"`,
        durationMs: Date.now() - start,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        target: 'netlify',
        message: `Netlify deploy failed: ${message}`,
        durationMs: Date.now() - start,
      };
    }
  },
};

// ---------------------------------------------------------------------------
// Registry + Auto-detection
// ---------------------------------------------------------------------------

export const deployAdapters: Record<string, DeployAdapter> = {
  cloudflare: cloudflareAdapter,
  vercel: vercelAdapter,
  netlify: netlifyAdapter,
};

/**
 * Auto-detect the deploy target from config and project files.
 * Priority: config.pledgepack.edge.target > wrangler.toml > vercel.json > netlify.toml > cloudflare (default)
 */
export function detectTarget(config: PledgeConfig): DeployTarget {
  // Check config — map edge target to a supported deploy target
  const edgeTarget = config.pledgepack?.edge?.target;
  if (edgeTarget === 'cloudflare' || edgeTarget === 'vercel' || edgeTarget === 'netlify') {
    return edgeTarget;
  }

  // Check for platform config files
  for (const [name, adapter] of Object.entries(deployAdapters)) {
    if (adapter.detect(config)) return name as DeployTarget;
  }

  // Default to cloudflare (best edge story)
  return 'cloudflare';
}

/**
 * Main deploy entry point. Builds the project and deploys to the target platform.
 */
export async function deploy(
  config: PledgeConfig,
  options: DeployOptions = {},
): Promise<DeployResult> {
  const start = Date.now();
  const target = options.target === 'auto' || !options.target
    ? detectTarget(config)
    : options.target;

  const adapter = deployAdapters[target];
  if (!adapter) {
    return {
      success: false,
      target,
      message: `Unknown deploy target: ${target}. Supported: cloudflare, vercel, netlify`,
      durationMs: Date.now() - start,
    };
  }

  // Step 1: Build
  console.log('\n  PledgeJS — Building for deployment...\n');
  const { execSync } = await import('node:child_process');
  // Re-invoke the running CLI entry (process.argv[1]) instead of bare `pledge`:
  // the bin is not on PATH when invoked via `node dist/bin.js` or a package
  // manager that doesn't shim .bin into PATH for the child process.
  const cliEntry = process.argv[1];
  const buildCmd = cliEntry
    ? `${JSON.stringify(process.execPath)} ${JSON.stringify(cliEntry)} build`
    : 'pledge build';
  try {
    execSync(buildCmd, {
      cwd: config.rootDir,
      stdio: options.verbose ? 'inherit' : 'pipe',
      encoding: 'utf-8',
    });
    console.log('  ✓ Build complete\n');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      target,
      message: `Build failed: ${message}`,
      durationMs: Date.now() - start,
    };
  }

  // Step 2: verify the freshly built output before anything is uploaded.
  if (options.afterBuild) {
    try {
      await options.afterBuild();
    } catch (err) {
      return {
        success: false,
        target,
        message: `Post-build check failed: ${err instanceof Error ? err.message : String(err)}`,
        durationMs: Date.now() - start,
      };
    }
  }

  // Step 3: Deploy
  console.log(`  → Deploying to ${adapter.name}...`);
  return adapter.deploy(config, options);
}
