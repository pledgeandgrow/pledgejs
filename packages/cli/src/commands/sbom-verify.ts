import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * G-67 strict deploy check: every SBOM that ships with a signature must
 * verify. Throws on the first failure (deploy() turns that into a failed
 * deploy before upload).
 */
export async function strictSbomCheck(rootDir: string, outDir: string): Promise<void> {
  const { verifySbomSignature } = await import('pledgestack-server');
  for (const name of ['bom.cdx.json', 'bom.spdx.json']) {
    const sbomPath = join(rootDir, outDir, name);
    if (!existsSync(`${sbomPath}.sig`)) continue;
    if (!verifySbomSignature(sbomPath)) {
      throw new Error(`SBOM signature verification failed for ${name} — strict deploy refuses unprovenanced artifacts.`);
    }
    console.log(`  ✓ SBOM provenance verified (${name})`);
  }
}
