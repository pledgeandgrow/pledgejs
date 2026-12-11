import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * SECURITY-100 Section I — adapter env hygiene: adapters never read server
 * env into request/response paths (84) and the Lambda adapter touches no
 * secrets (87).
 */

const srcDir = dirname(fileURLToPath(import.meta.url));
const adapterSources = readdirSync(srcDir)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.d.ts'))
  .map((f) => ({ name: f, src: readFileSync(join(srcDir, f), 'utf-8') }));

describe('SECURITY-100 #84: adapters never propagate server env', () => {
  it('there are adapter sources to audit', () => {
    expect(adapterSources.map((s) => s.name)).toEqual(
      expect.arrayContaining(['cloudflare.ts', 'lambda.ts', 'netlify.ts', 'vercel.ts', 'deno.ts']),
    );
  });

  it('zero process.env / Deno.env / Bun.env references in packages/adapters/src', () => {
    const offenders = adapterSources
      .filter(({ src }) => /\bprocess\s*\.\s*env\b|\bprocess\s*\[\s*['"]env['"]\s*\]|\bDeno\s*\.\s*env\b|\bBun\s*\.\s*env\b/.test(src))
      .map((s) => s.name);
    expect(offenders).toEqual([]);
  });
});

describe('SECURITY-100 #87: Lambda adapter reads and stores no secrets', () => {
  const lambda = adapterSources.find((s) => s.name === 'lambda.ts')!.src;

  it('reads no environment and calls no secrets/parameter APIs', () => {
    expect(lambda).not.toMatch(/\bprocess\b/);
    expect(lambda).not.toMatch(/SecretsManager|SSM|getParameter|KMS|decrypt/i);
  });

  it('imports nothing beyond the framework and node builtins', () => {
    const specifiers = [...lambda.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const s of specifiers) expect(s).toMatch(/^(pledgestack-[\w-]+(\/[\w-]+)?|node:[\w/]+|\.\.?\/.+)$/);
  });
});
