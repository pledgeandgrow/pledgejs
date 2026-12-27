import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { RuntimeCsp } from 'pledgestack-server';
import type { PledgeConfig } from 'pledgestack-shared';

/** Manifest-derived runtime security inputs (CONTRACT §5–§6). */
export interface RuntimeSecurity {
  csp: RuntimeCsp;
  capabilities: string[];
  /** Manifest routes with their capabilities (per-route egress, ROADMAP-2 goal 146). */
  routes: Array<{ path: string; file: string; capabilities: string[] }>;
}

/**
 * Checks the build's manifest and reads from it what the server enforces.
 * `security` is null when there is no manifest; `errors` means: do not serve.
 */
export async function readRuntimeSecurity(config: Pick<PledgeConfig, 'rootDir' | 'outDir'>): Promise<{ security: RuntimeSecurity | null; errors: string[]; warnings: string[] }> {
  const manifestPath = join(config.rootDir, config.outDir, '__pledge_ps_manifest.json');
  if (!existsSync(manifestPath)) return { security: null, errors: [], warnings: [] };
  const { validateManifestFile, manifestCspSources, manifestCapabilities } = await import('pledgestack-bundler-pledgepack');
  const v = validateManifestFile(manifestPath, { strict: true });
  if (!v.ok) return { security: null, errors: v.errors, warnings: v.warnings };
  const m = v.manifest as unknown as Parameters<typeof manifestCspSources>[0] & Parameters<typeof manifestCapabilities>[0];
  const sources = manifestCspSources(m);
  return {
    security: {
      csp: { scriptHashes: sources.scriptHashes, styleHashes: sources.styleHashes },
      capabilities: manifestCapabilities(m),
      routes: (m.routes ?? []).map((r) => ({ path: r.path, file: r.file, capabilities: [...(r.capabilities ?? [])] })),
    },
    errors: [],
    warnings: v.warnings,
  };
}
