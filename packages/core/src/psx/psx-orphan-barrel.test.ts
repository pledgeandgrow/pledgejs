import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * SECURITY-100 J-91 — orphaned PSX modules stay out of the public barrel and
 * out of every production import graph until they are production-audited.
 */

const psxDir = dirname(fileURLToPath(import.meta.url));
const packagesDir = join(psxDir, '..', '..', '..');
const ORPHANS = ['edge-durable-objects', 'lambda-psx', 'multi-region', 'monitoring-dashboard'];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) out.push(...sourceFiles(p));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(p);
    }
  }
  return out;
}

describe('SECURITY-100 #91: orphaned PSX modules are excluded from the barrel', () => {
  const barrel = readFileSync(join(psxDir, 'index.ts'), 'utf-8').replace(/\r\n/g, '\n');
  const exported = [...barrel.matchAll(/^export\s+(?:\*|\{[^}]*\})\s+from\s+['"]\.\/([\w-]+)['"]/gm)].map((m) => m[1]);

  it('the barrel re-exports modules, but none of the orphans', () => {
    expect(exported.length).toBeGreaterThan(20);
    for (const o of ORPHANS) expect(exported).not.toContain(o);
  });

  it('the exclusion is documented in the barrel', () => {
    expect(barrel).toMatch(/edge-durable-objects, lambda-psx, multi-region, monitoring-dashboard are\s*\n\/\/ intentionally NOT re-exported/);
  });

  it('no non-test source anywhere under packages/ imports an orphan module', () => {
    const importers: string[] = [];
    for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      let files: string[] = [];
      try {
        files = sourceFiles(join(packagesDir, pkg.name, 'src'));
      } catch {
        continue;
      }
      for (const f of files) {
        const src = readFileSync(f, 'utf-8');
        for (const o of ORPHANS) {
          const re = new RegExp(`(?:from\\s+|import\\(\\s*)['"][^'"]*\\/${o}(?:\\.js|\\.ts)?['"]`);
          if (re.test(src)) importers.push(`${f} -> ${o}`);
        }
      }
    }
    expect(importers).toEqual([]);
  });
});
