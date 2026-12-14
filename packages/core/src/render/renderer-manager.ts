/**
 * Renderer manager — resolves the React renderer adapter.
 *
 * React is the only renderer (VISION.md); the registry stays as the seam
 * between core and pledgestack-renderer-react so core has no compile-time
 * dependency on the renderer package (renderer-react depends on core).
 */

import type { PledgeConfig, RendererAdapter } from 'pledgestack-shared';
import { getRendererRegistry, frameworkMigrationMessage } from 'pledgestack-shared';

let initialized = false;

/**
 * Initializes the renderer registry with the React adapter.
 * Called once at server startup.
 */
export async function initRenderer(config: PledgeConfig): Promise<RendererAdapter> {
  const framework = (config.framework ?? 'react') as string;
  if (framework !== 'react') throw new Error(frameworkMigrationMessage(framework));
  const registry = getRendererRegistry();

  let adapter = registry.get('react');

  if (!adapter) {
    // The specifier is built from a variable (not a string literal) so
    // TypeScript does not statically resolve the renderer package's source —
    // a literal specifier creates a circular project reference.
    const rendererModuleName: string = 'pledgestack-renderer-react';
    try {
      await import(rendererModuleName);
      adapter = registry.get('react');
    } catch {
      // Adapter package not installed
    }
  }

  if (!adapter) {
    throw new Error('No renderer adapter available. Install pledgestack-renderer-react (bundled in the pledgestack package).');
  }

  registry.setDefault(adapter.framework);
  initialized = true;
  return adapter;
}

/**
 * Gets the active renderer adapter.
 * Must be called after initRenderer().
 */
export function getRenderer(): RendererAdapter {
  const registry = getRendererRegistry();
  const adapter = registry.getDefault();
  if (!adapter) {
    throw new Error('Renderer not initialized. Call initRenderer() first.');
  }
  return adapter;
}

/**
 * Whether the renderer has been initialized.
 */
export function isRendererInitialized(): boolean {
  return initialized;
}
