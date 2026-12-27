/** VEX (OpenVEX) next to each built app's SBOM. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateVex, OPENVEX_CONTEXT, parseVexStatements, VexError, writeVex, type VexStatementInput } from './vex';

const sbom = {
  serialNumber: 'urn:uuid:1',
  components: [
    { name: 'left-pad', version: '1.3.0', type: 'library' as const, purl: 'pkg:npm/left-pad@1.3.0' },
    { name: 'left-pad', version: '1.1.0', type: 'library' as const, purl: 'pkg:npm/left-pad@1.1.0' },
    { name: '@scope/kit', version: '2.0.0', type: 'library' as const },
  ],
};
const ok: VexStatementInput = {
  vulnerability: 'CVE-2026-1234', package: 'left-pad', status: 'not_affected',
  justification: 'vulnerable_code_not_in_execute_path', note: 'Only padStart is used; the flaw is in padEnd.',
};
const problems = (fn: () => unknown): string[] => {
  try { fn(); } catch (e) { if (e instanceof VexError) return e.problems; throw e; }
  return [];
};

describe('VEX statements', () => {
  it('accepts a justified statement and lists every problem of a bad file at once', () => {
    expect(parseVexStatements(JSON.stringify({ statements: [ok] }))).toEqual([ok]);
    const bad = problems(() => parseVexStatements(JSON.stringify({ statements: [
      { vulnerability: 'not an id', package: '', status: 'maybe' },
      { vulnerability: 'CVE-2026-1', package: 'a', status: 'not_affected' },
      { vulnerability: 'GHSA-aaaa-bbbb-cccc', package: 'a', status: 'affected' },
      { vulnerability: 'CVE-2026-99999', package: 'a', status: 'fixed', justification: 'component_not_present' },
      ok, ok,
    ] })));
    expect(bad.join('\n')).toMatch(/statements\[0\]: "vulnerability" must be an advisory id/);
    expect(bad.join('\n')).toMatch(/statements\[0\]: "package"/);
    expect(bad.join('\n')).toMatch(/statements\[0\]: "status"/);
    expect(bad.join('\n')).toMatch(/statements\[1\]: not_affected needs a "justification"/);
    expect(bad.join('\n')).toMatch(/statements\[1\]: not_affected needs a "note"/);
    expect(bad.join('\n')).toMatch(/statements\[2\]: affected needs an "action"/);
    expect(bad.join('\n')).toMatch(/statements\[3\]: "justification" is only for not_affected/);
    expect(bad.join('\n')).toMatch(/statements\[5\]: duplicate statement/);
    expect(problems(() => parseVexStatements('{'))[0]).toMatch(/not valid JSON/);
    expect(problems(() => parseVexStatements('[]'))[0]).toMatch(/expected \{ "statements"/);
  });

  it('builds an OpenVEX document whose products are the SBOM components', () => {
    const doc = generateVex(sbom, [ok, { vulnerability: 'GHSA-2222-3333-4444', package: '@scope/kit', version: '2.0.0', status: 'affected', action: 'Upgrade to 2.0.1.' }], { author: 'Acme Security', timestamp: '2026-12-15T00:00:00.000Z' });
    expect(doc['@context']).toBe(OPENVEX_CONTEXT);
    expect(doc).toMatchObject({ author: 'Acme Security', version: 1, timestamp: '2026-12-15T00:00:00.000Z', tooling: 'pledgestack' });
    expect(doc.statements).toEqual([
      {
        vulnerability: { name: 'CVE-2026-1234' },
        products: [{ '@id': 'pkg:npm/left-pad@1.1.0' }, { '@id': 'pkg:npm/left-pad@1.3.0' }],
        status: 'not_affected', justification: 'vulnerable_code_not_in_execute_path',
        impact_statement: 'Only padStart is used; the flaw is in padEnd.', timestamp: '2026-12-15T00:00:00.000Z',
      },
      {
        vulnerability: { name: 'GHSA-2222-3333-4444' }, products: [{ '@id': 'pkg:npm/@scope/kit@2.0.0' }],
        status: 'affected', action_statement: 'Upgrade to 2.0.1.', timestamp: '2026-12-15T00:00:00.000Z',
      },
    ]);
  });

  it('refuses a statement about a package or version that is not in the build', () => {
    expect(problems(() => generateVex(sbom, [{ ...ok, package: 'right-pad' }], { author: 'a' }))[0]).toMatch(/right-pad is not in the build/);
    expect(problems(() => generateVex(sbom, [{ ...ok, version: '9.9.9' }], { author: 'a' }))[0]).toMatch(/left-pad@9\.9\.9 is not in the build/);
    expect(problems(() => generateVex(sbom, [ok], { author: ' ' }))[0]).toMatch(/author is required/);
  });

  it('is reproducible: same statements and build give the same id, a different build a different one', () => {
    const a = generateVex(sbom, [ok], { author: 'a', timestamp: '2026-01-01T00:00:00.000Z' });
    const b = generateVex(sbom, [ok], { author: 'a', timestamp: '2026-06-01T00:00:00.000Z' });
    const c = generateVex({ ...sbom, serialNumber: 'urn:uuid:2' }, [ok], { author: 'a' });
    expect(a['@id']).toBe(b['@id']);
    expect(a['@id']).not.toBe(c['@id']);
    expect(a['@id']).toMatch(/^https:\/\/openvex\.dev\/docs\/public\/vex-[0-9a-f]{64}$/);
  });

  describe('writeVex', () => {
    let root: string;
    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'pledge-vex-'));
      mkdirSync(join(root, '.pledge'));
      writeFileSync(join(root, '.pledge', 'bom.cdx.json'), JSON.stringify(sbom));
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it('writes nothing when the app has no statements', () => {
      expect(writeVex(root, join(root, '.pledge'), join(root, '.pledge', 'bom.cdx.json'))).toEqual({ path: null, statements: 0 });
    });

    it('writes vex.openvex.json next to the SBOM, with the author from the file', () => {
      mkdirSync(join(root, 'security'));
      writeFileSync(join(root, 'security', 'vex.json'), JSON.stringify({ author: 'Acme Security', statements: [ok] }));
      const r = writeVex(root, join(root, '.pledge'), join(root, '.pledge', 'bom.cdx.json'));
      expect(r.statements).toBe(1);
      const doc = JSON.parse(readFileSync(r.path!, 'utf8'));
      expect(doc.author).toBe('Acme Security');
      expect(doc.statements[0].products).toHaveLength(2);
    });

    it('fails the build step when the file has no author or names a missing package', () => {
      mkdirSync(join(root, 'security'));
      writeFileSync(join(root, 'security', 'vex.json'), JSON.stringify({ statements: [ok] }));
      expect(() => writeVex(root, join(root, '.pledge'), join(root, '.pledge', 'bom.cdx.json'))).toThrow(/needs an "author"/);
      writeFileSync(join(root, 'security', 'vex.json'), JSON.stringify({ author: 'a', statements: [{ ...ok, package: 'gone' }] }));
      expect(() => writeVex(root, join(root, '.pledge'), join(root, '.pledge', 'bom.cdx.json'))).toThrow(/gone is not in the build/);
    });
  });
});
