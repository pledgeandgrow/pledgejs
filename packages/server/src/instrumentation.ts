/**
 * instrumentation.ts — Server lifecycle hooks for startup initialization.
 *
 * Supports a `register()` export from `instrumentation.ts` in the app root,
 * called once during server startup before any requests are handled.
 * Used for OpenTelemetry setup, DB pool initialization, feature flag bootstrap, etc.
 */

export interface InstrumentationContext {
  /** The resolved PledgeConfig */
  config: import('pledgestack-shared').PledgeConfig;
  /** The server instance (Node.js http.Server or edge adapter) */
  server: unknown;
  /** Whether the server is starting in dev or production mode */
  isDev: boolean;
}

export type RegisterFunction = (context: InstrumentationContext) => void | Promise<void>;

/**
 * Registry for instrumentation register() functions.
 * In practice, the framework loads `instrumentation.ts` from the app root
 * and calls its `register()` export. This module provides the type contract
 * and a programmatic registry for plugins and testing.
 */
const registerFunctions: Array<{ name: string; fn: RegisterFunction }> = [];

export function registerInstrumentation(name: string, fn: RegisterFunction): void {
  registerFunctions.push({ name, fn });
}

export async function runInstrumentation(context: InstrumentationContext): Promise<void> {
  for (const { name, fn } of registerFunctions) {
    try {
      await fn(context);
    } catch (err) {
      console.error(`[pledgestack] Instrumentation "${name}" failed:`, err);
      throw err;
    }
  }
}

export function clearInstrumentation(): void {
  registerFunctions.length = 0;
}

export function getRegisteredInstrumentations(): string[] {
  return registerFunctions.map((r) => r.name);
}

/**
 * Loads and executes the `register()` function from the app's `instrumentation.ts`:
 * from source in dev, from the build in production. Called by the server
 * during startup. An app without the file is fine; one whose file does not
 * load, or whose `register()` fails, rejects with the reason.
 */
export async function loadInstrumentation(
  config: import('pledgestack-shared').PledgeConfig,
  server: unknown,
  isDev: boolean,
  pledgepackPort?: number,
  adapter?: import('pledgestack-shared').BundlerAdapter,
): Promise<void> {
  const { loadAppModule } = await import('./app-module');
  const { createModuleLoader } = await import('./module-loader');
  const mod = await loadAppModule(createModuleLoader(config, isDev, pledgepackPort, adapter), config, 'instrumentation', isDev);
  if (typeof mod?.register === 'function') {
    await mod.register({ config, server, isDev } as InstrumentationContext);
  }
}
