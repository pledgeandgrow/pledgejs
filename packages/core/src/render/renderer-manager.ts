/**
 * Renderer manager — resolves the renderer adapter.
 *
 * `render: 'react'` (default) uses pledgestack-renderer-react through the
 * registry; `render: 'html'` uses pledgestack-html's adapter (pages without
 * React, interactive parts as sprouts: docs/design/html-renderer-and-sprouts.md).
 * Both are loaded by computed specifiers so core has no compile-time
 * dependency on either (they depend on core/shared).
 */

import type { PledgeConfig, RendererAdapter } from 'pledgestack-shared';
import { getRendererRegistry, frameworkMigrationMessage } from 'pledgestack-shared';

let initialized = false;
/** The html adapter when `render: 'html'` (it is not in the registry: the registry is keyed by framework, and sprouts are React). */
let htmlAdapter: RendererAdapter | undefined;

const HTML_FACTORY_KEY = Symbol.for('pledgestack.htmlRendererFactory');

/**
 * Registers how to create the html adapter. The `pledgestack` package does this
 * at startup (it bundles pledgestack-html); without it `initRenderer` imports
 * `pledgestack-html/adapter` by name.
 */
export function registerHtmlRendererFactory(factory: () => RendererAdapter): void {
  (globalThis as Record<symbol, unknown>)[HTML_FACTORY_KEY] = factory;
}

/**
 * Initializes the renderer registry with the React adapter.
 * Called once at server startup.
 */
export async function initRenderer(config: PledgeConfig): Promise<RendererAdapter> {
  const framework = (config.framework ?? 'react') as string;
  if (framework !== 'react') throw new Error(frameworkMigrationMessage(framework));
  htmlAdapter = undefined;
  if (config.render === 'html') {
    const registered = (globalThis as Record<symbol, unknown>)[HTML_FACTORY_KEY] as (() => RendererAdapter) | undefined;
    if (registered) {
      htmlAdapter = registered();
      initialized = true;
      return htmlAdapter;
    }
    const htmlModuleName: string = 'pledgestack-html/adapter';
    let mod: { createHtmlRenderer?: () => RendererAdapter };
    try {
      mod = (await import(htmlModuleName)) as typeof mod;
    } catch (err) {
      throw new Error(`render: 'html' needs pledgestack-html (bundled in the pledgestack package): ${(err as Error).message}`);
    }
    if (typeof mod.createHtmlRenderer !== 'function') throw new Error('pledgestack-html/adapter does not export createHtmlRenderer()');
    htmlAdapter = mod.createHtmlRenderer();
    initialized = true;
    return htmlAdapter;
  }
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
  if (htmlAdapter) return htmlAdapter;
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

/** True when pages render with pledgestack-html (`render: 'html'`). */
export function isHtmlRenderer(): boolean {
  return htmlAdapter !== undefined;
}
