import type { PledgeConfig } from './config';

/**
 * Bundler adapter types.
 *
 * PledgeStack supports pluggable bundlers. The default is PledgePack (Rust-based)
 * and it is the only supported production bundler — `pledge build` refuses
 * `bundler: 'vite'` unless PLEDGE_ALLOW_VITE_BUILD=1 is set (unsupported
 * escape hatch — itself disabled under `security: 'strict'`). The Vite adapter remains supported for `pledge dev` and
 * single-file transforms in environments where the native PledgePack
 * binary can't run. Select it by installing `pledgestack-bundler-vite`
 * and setting `bundler` in pledge.config.ts.
 *
 * ## Usage in pledge.config.ts
 * ```typescript
 * import { defineConfig } from 'pledgestack-shared';
 *
 * export default defineConfig({
 *   bundler: 'vite', // or 'pledgepack' (default)
 * });
 * ```
 *
 * ## Implementing a custom adapter
 * ```typescript
 * import { createBundlerAdapter } from 'pledgestack-shared';
 *
 * export default createBundlerAdapter({
 *   name: 'my-bundler',
 *   build: async (config) => { ... },
 *   startDevServer: async (config) => { ... },
 *   transformFile: async (sourcePath, isDev) => { ... },
 * });
 * ```
 */

/** Which bundler to use for transforms and builds */
export type BundlerType = 'pledgepack' | 'vite';

/** Result of a build operation */
export interface BuildResult {
  /** Output directory where bundled files were written */
  outDir: string;
  /** Whether the build succeeded */
  success: boolean;
  /** Error message if the build failed */
  error?: string;
  /** Warnings generated during build */
  warnings?: string[];
  /** Duration of the build in milliseconds */
  durationMs?: number;
  /**
   * PledgePack policy diagnostics (CONTRACT §4) — present when the bundler
   * reported any. `exitCode: 3` means the build was refused for policy
   * violations; the CLI renders `rendered` and exits with the same code.
   */
  diagnostics?: {
    exitCode?: number;
    rendered: string;
    items: Array<{ code: string; severity: 'error' | 'warning'; message: string; module?: string; route?: string; capability?: string; import_chain?: string[] }>;
  };
}

/** Dev server handle returned by startDevServer */
export interface DevServerHandle {
  /** The port the dev server is listening on */
  port: number;
  /** The hostname the dev server is listening on */
  hostname: string;
  /** Stop the dev server */
  stop(): Promise<void>;
  /** Reload a specific module (HMR) */
  reload?(modulePath: string): void;
  /** Reload all modules */
  reloadAll?(): void;
}

/** Options for transforming a single file */
export interface TransformOptions {
  /** Whether we're in dev mode (affects sourcemaps, minification) */
  isDev: boolean;
  /** Port of the dev server (if running) */
  devServerPort?: number;
  /** Project root directory — used for resolving relative paths to the dev server */
  rootDir?: string;
  /** Hostname of the dev server (defaults to 'localhost'). Must match the
   * hostname the bundler's dev server was started with — if the server binds
   * to 0.0.0.0 or a LAN IP, transforms fetched via `localhost` will fail. */
  hostname?: string;
  /** `config.render`: `'html'` compiles JSX (except `*.sprout.*` files) for pledgestack/html. */
  render?: 'react' | 'html';
}

/** Result of transforming a file */
export interface TransformResult {
  /** The transformed code as a file:// URL suitable for dynamic import() */
  fileUrl: string;
  /** Whether the transform was served from cache */
  cached?: boolean;
}

/**
 * Bundler adapter interface.
 *
 * Each bundler (PledgePack, Vite) implements this interface
 * to provide build, dev server, and transform capabilities.
 */
export interface BundlerAdapter {
  /** The name of the bundler (e.g., 'pledgepack', 'vite') */
  readonly name: BundlerType;

  /**
   * Build the project for production.
   * Transforms all source files, bundles client/server code, and writes output.
   */
  build(config: PledgeConfig): Promise<BuildResult>;

  /**
   * Start a development server with HMR support.
   * Returns a handle to the running server.
   */
  startDevServer(config: PledgeConfig, options: DevServerOptions): Promise<DevServerHandle>;

  /**
   * Transform a single source file (TS/TSX/JSX/MDX) to JavaScript.
   * Returns a file:// URL that can be dynamically imported.
   *
   * In dev mode, this may fetch from the dev server.
   * In production, this reads from the pre-built output.
   */
  transformFile(sourcePath: string, options: TransformOptions): Promise<TransformResult>;

  /**
   * Resolve a source file path to its production bundle path.
   * Used by the module loader to find pre-built modules.
   */
  resolveProductionPath(sourcePath: string, config: PledgeConfig): string;

  /**
   * Dev only (ROADMAP-2 goal 122): the devtools security panel data — per
   * route, capabilities (used, granted, ungranted), permissions, validated
   * inputs and shipped JS. `pledge dev` serves it at
   * `/__pledge__/security-panel.json` for the dev overlay's Security panel.
   */
  securityPanel?(config: PledgeConfig): unknown;

  /**
   * Clean up any resources (temp files, caches, etc.)
   */
  dispose?(): Promise<void>;
}

/** Options for starting a dev server */
export interface DevServerOptions {
  /** Port for the main SSR server */
  port?: number;
  /** Port for the bundler's dev server; without one the adapter takes a free port and returns it */
  bundlerPort?: number;
  /** Hostname to listen on */
  hostname?: string;
}

/**
 * Helper to define a bundler adapter with full type safety.
 */
export function createBundlerAdapter(adapter: BundlerAdapter): BundlerAdapter {
  return adapter;
}
