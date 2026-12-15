import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const cp = vi.hoisted(() => ({ execFileSync: vi.fn() }));
vi.mock('node:child_process', () => ({ execFileSync: cp.execFileSync }));

import {
  buildTimestamp, checkDependencyAllowlist, checkLicenseCompliance, checkPinnedVersions, generateProvenance, generateSBOM,
  generateSigstoreConfig, matchSecretPatterns, scanForSecrets, signSbom, signSbomEd25519, verifyProvenance, verifySbomEd25519,
  verifySbomSignature, verifySigstoreSignature, writeSBOM,
} from './supply-chain';

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'pledge-sc-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  cp.execFileSync.mockReset();
  vi.unstubAllEnvs();
});

function npmProject(): string {
  const root = tmp();
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({
    packages: {
      '': { version: '1.0.0' },
      'node_modules/mit-lib': { version: '1.0.0', license: 'MIT' },
      'node_modules/gpl-lib': { version: '2.0.0', license: 'GPL-3.0-or-later' },
      'node_modules/a/node_modules/mit-lib': { version: '1.0.0', license: 'MIT' },
      'node_modules/dual': { version: '1.0.0', license: ['MIT', 'GPL-2.0'] },
      'node_modules/sspl-db': { version: '3.0.0', license: 'SSPL-1.0' },
      'node_modules/both': { version: '1.0.0', license: '(MIT AND AGPL-3.0)' },
      'node_modules/dev-tool': { version: '0.1.0', dev: true },
      'node_modules/noversion': {},
    },
  }));
  return root;
}

describe('SBOM from a package-lock.json', () => {
  it('extracts deduplicated components with licences and dev scope', () => {
    const sbom = generateSBOM(npmProject(), 'spdx');
    expect(sbom.bomFormat).toBe('spdx');
    expect(sbom.specVersion).toBe('2.3');
    const names = sbom.components.map((c) => c.name);
    expect(names).toEqual(['both', 'dev-tool', 'dual', 'gpl-lib', 'mit-lib', 'sspl-db']);
    expect(sbom.components.find((c) => c.name === 'dual')?.licenses).toEqual(['MIT OR GPL-2.0']);
    expect(sbom.components.find((c) => c.name === 'dev-tool')).toMatchObject({ scope: 'optional' });
    expect(sbom.components.find((c) => c.name === 'dev-tool')?.licenses).toBeUndefined();
    expect(sbom.serialNumber).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('tolerates a malformed package-lock.json', () => {
    const root = tmp();
    writeFileSync(join(root, 'package-lock.json'), '{oops');
    expect(generateSBOM(root).components).toEqual([]);
  });

  it('writes cyclonedx and spdx files', () => {
    const root = npmProject();
    const out = join(root, 'out', 'deep');
    const p = writeSBOM(root, out);
    expect(p.endsWith('bom.cdx.json')).toBe(true);
    expect(JSON.parse(readFileSync(p, 'utf8')).bomFormat).toBe('cyclonedx');
    expect(writeSBOM(root, out, 'spdx').endsWith('bom.spdx.json')).toBe(true);
  });

  it('reads workspace packages and licence fields from installed packages (pnpm)', () => {
    const root = tmp();
    writeFileSync(join(root, 'pnpm-lock.yaml'), [
      'lockfileVersion: 9.0', '', 'packages:', '',
      '  obj-lic@1.0.0:', '    resolution: {}', '',
      '  legacy@2.0.0:', '',
      '  \'@scope/stored@3.0.0\':', '',
      '  broken@1.0.0:', '',
      'snapshots:', '  ignored@9.9.9:',
    ].join('\n'));
    const nm = join(root, 'node_modules');
    mkdirSync(join(nm, 'obj-lic'), { recursive: true });
    writeFileSync(join(nm, 'obj-lic', 'package.json'), JSON.stringify({ license: { type: 'BSD-3-Clause' } }));
    mkdirSync(join(nm, 'legacy'), { recursive: true });
    writeFileSync(join(nm, 'legacy', 'package.json'), JSON.stringify({ licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] }));
    const stored = join(nm, '.pnpm', '@scope+stored@3.0.0_peer', 'node_modules', '@scope', 'stored');
    mkdirSync(stored, { recursive: true });
    writeFileSync(join(stored, 'package.json'), JSON.stringify({ license: 'ISC' }));
    mkdirSync(join(nm, 'broken'), { recursive: true });
    writeFileSync(join(nm, 'broken', 'package.json'), '{bad');
    const pk = join(root, 'packages');
    mkdirSync(join(pk, 'app'), { recursive: true });
    writeFileSync(join(pk, 'app', 'package.json'), JSON.stringify({ name: 'my-app', version: '' }));
    mkdirSync(join(pk, 'bad'), { recursive: true });
    writeFileSync(join(pk, 'bad', 'package.json'), '{bad');
    mkdirSync(join(pk, 'empty'), { recursive: true });
    writeFileSync(join(pk, 'file.txt'), 'x');
    const comps = generateSBOM(root).components;
    const by = Object.fromEntries(comps.map((c) => [c.name, c]));
    expect(by['obj-lic'].licenses).toEqual(['BSD-3-Clause']);
    expect(by.legacy.licenses).toEqual(['MIT OR Apache-2.0']);
    expect(by['@scope/stored'].licenses).toEqual(['ISC']);
    expect(by.broken.licenses).toBeUndefined();
    expect(by['my-app']).toMatchObject({ type: 'application', version: '0.0.0' });
    expect(by.ignored).toBeUndefined();
  });

  it('buildTimestamp honours SOURCE_DATE_EPOCH', () => {
    expect(buildTimestamp({ SOURCE_DATE_EPOCH: '0' })).toBe('1970-01-01T00:00:00.000Z');
    expect(buildTimestamp({ SOURCE_DATE_EPOCH: 'nope' })).toMatch(/^\d{4}-/);
  });
});

describe('licence compliance', () => {
  it('flags copyleft and restricted licences; OR takes the best, AND the worst', () => {
    const r = checkLicenseCompliance(npmProject());
    expect(r.passed).toBe(false);
    expect(r.violations.map((v) => [v.packageName, v.category]).sort()).toEqual([
      ['both', 'copyleft'], ['gpl-lib', 'copyleft'], ['sspl-db', 'restricted'],
    ]);
    expect(r.totalPackages).toBe(6);
  });

  it('honours allowList and the block switches', () => {
    const root = npmProject();
    expect(checkLicenseCompliance(root, { blockCopyleft: false }).violations.map((v) => v.packageName)).toEqual(['sspl-db']);
    expect(checkLicenseCompliance(root, { blockRestricted: false, allowList: ['gpl-lib', 'both'] }).passed).toBe(true);
  });
});

describe('pinned versions', () => {
  it('passes without packages/ and flags ranged pledgestack-* deps', () => {
    expect(checkPinnedVersions(tmp()).passed).toBe(true);
    const root = tmp();
    const pk = join(root, 'packages');
    mkdirSync(join(pk, 'a'), { recursive: true });
    writeFileSync(join(pk, 'a', 'package.json'), JSON.stringify({
      dependencies: { 'pledgestack-core': '^1.0.0', react: '^19.0.0' },
      devDependencies: { 'pledgestack-shared': '1.0.0' },
      peerDependencies: { 'pledgestack-auth': '>=1' },
    }));
    mkdirSync(join(pk, 'b'), { recursive: true });
    writeFileSync(join(pk, 'b', 'package.json'), '{bad');
    mkdirSync(join(pk, 'c'), { recursive: true });
    writeFileSync(join(pk, 'readme.md'), '');
    const r = checkPinnedVersions(root);
    expect(r.passed).toBe(false);
    expect(r.violations).toEqual([
      { package: 'pledgestack-core', expected: 'exact (no ^, ~, >)', actual: '^1.0.0' },
      { package: 'pledgestack-auth', expected: 'exact (no ^, ~, >)', actual: '>=1' },
    ]);
  });
});

describe('provenance and sigstore metadata', () => {
  it('generates a verifiable SLSA attestation and reports missing fields', () => {
    const p = generateProvenance('pkg', 'abc', { sourceUri: 'https://git.example/x', sourceDigest: 'deadbeef', builderId: 'b', buildType: 't' });
    expect(p.subject.digest.sha256).toBe('abc');
    expect(p.invocation.configSource).toEqual({ uri: 'https://git.example/x', digest: { sha1: 'deadbeef' } });
    expect(p.builder.id).toBe('b');
    expect(verifyProvenance(p)).toEqual({ valid: true, errors: [] });
    const d = generateProvenance('pkg', 'abc');
    expect(d.buildType).toContain('slsa.dev');
    const broken = { ...d, schema: 'x', subject: { name: 'p', digest: {} }, builder: { id: '' }, metadata: { ...d.metadata, completeness: { parameters: false, environment: false, materials: false } } };
    expect(verifyProvenance(broken as never).errors).toEqual([
      'Invalid schema', 'Missing subject digest', 'Missing builder ID',
      'Parameters completeness not verified', 'Environment completeness not verified', 'Materials completeness not verified',
    ]);
  });

  it('describes sigstore signing', () => {
    const c = generateSigstoreConfig('pledgestack', '1.2.3');
    expect(c.verifyCommand).toBe('npm audit signatures pledgestack@1.2.3');
    expect(c.signingConfig).toMatchObject({ package: 'pledgestack', version: '1.2.3', signer: 'sigstore' });
    // It is not implemented, so it must not report a verification.
    expect(verifySigstoreSignature('pledgestack', '1.2.3')).toMatchObject({ packageName: 'pledgestack', version: '1.2.3', verified: false, signatures: 0 });
  });
});

describe('dependency allowlist', () => {
  it('flags blocked and unlisted packages; patterns and names allow', () => {
    const r = checkDependencyAllowlist(npmProject(), { allowed: ['mit-lib'], allowedPatterns: ['gpl-*', 'dual'], blocked: ['sspl-db'] });
    expect(r.violations).toEqual(expect.arrayContaining([
      { package: 'sspl-db', reason: 'Explicitly blocked' },
      { package: 'both', reason: 'Not in allowlist' },
      { package: 'dev-tool', reason: 'Not in allowlist' },
    ]));
    expect(r.violations.map((v) => v.package)).not.toContain('mit-lib');
    expect(r.violations.map((v) => v.package)).not.toContain('gpl-lib');
    expect(r.violations.map((v) => v.package)).not.toContain('dual');
    expect(checkDependencyAllowlist(tmp()).passed).toBe(true);
  });
});

describe('secret scanning', () => {
  it('matches known credential patterns', () => {
    expect(matchSecretPatterns('AKIAABCDEFGHIJKLMNOP').map((m) => m.type)).toEqual(['AWS Access Key']);
    expect(matchSecretPatterns('postgres://user:pw@host/db').map((m) => m.type)).toContain('Database URL');
    expect(matchSecretPatterns('hello world')).toEqual([]);
  });

  it('scans files, honours extensions and ignore lists, and redacts snippets', () => {
    const root = tmp();
    writeFileSync(join(root, 'a.ts'), `const ok = 1;\nconst k = "ghp_${'a'.repeat(36)}";\n`);
    writeFileSync(join(root, '.env.local'), 'password = "supersecretvalue"\n');
    writeFileSync(join(root, 'notes.md'), 'AKIAABCDEFGHIJKLMNOP');
    mkdirSync(join(root, 'node_modules'));
    writeFileSync(join(root, 'node_modules', 'x.ts'), 'AKIAABCDEFGHIJKLMNOP');
    mkdirSync(join(root, 'skipme'));
    writeFileSync(join(root, 'skipme', 'x.ts'), 'AKIAABCDEFGHIJKLMNOP');
    const r = scanForSecrets(root, { ignorePaths: ['skipme'] });
    expect(r.passed).toBe(false);
    expect(r.scannedFiles).toBe(2);
    const gh = r.findings.find((f) => f.type === 'GitHub Token')!;
    expect(gh.line).toBe(2);
    expect(gh.snippet).toBe('ghp_aa...[redacted]');
    expect(r.findings.some((f) => f.type === 'Generic Secret')).toBe(true);
    expect(scanForSecrets(join(root, 'missing')).scannedFiles).toBe(0);
  });
});

describe('SBOM signatures', () => {
  it('Ed25519: signs with a seed and verifies only with the matching key and content', () => {
    const root = tmp();
    const sbom = join(root, 'bom.json');
    writeFileSync(sbom, '{"a":1}');
    expect(signSbomEd25519(sbom, '')).toBeNull();
    const s = signSbomEd25519(sbom, 'seed-1')!;
    expect(s.publicKey).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(`${sbom}.pub`, 'utf8').trim()).toBe(s.publicKey);
    expect(verifySbomEd25519(sbom, s.publicKey)).toBe(true);
    const other = signSbomEd25519(join(root, 'bom.json'), 'seed-2')!;
    expect(verifySbomEd25519(sbom, s.publicKey)).toBe(false);
    expect(verifySbomEd25519(sbom, other.publicKey)).toBe(true);
    writeFileSync(sbom, '{"a":2}');
    expect(verifySbomEd25519(sbom, other.publicKey)).toBe(false);
    expect(verifySbomEd25519(join(root, 'none.json'), other.publicKey)).toBe(false);
  });

  it('cosign signing is opt-in and returns null when cosign fails', () => {
    expect(signSbom('/x/bom.json')).toBeNull();
    expect(cp.execFileSync).not.toHaveBeenCalled();
    vi.stubEnv('PLEDGE_SBOM_SIGN', '1');
    expect(signSbom('/x/bom.json', { identity: 'id', issuer: 'iss' })).toEqual({ signaturePath: '/x/bom.json.sig', certificatePath: '/x/bom.json.pem' });
    const args = cp.execFileSync.mock.calls[0][1] as string[];
    expect(cp.execFileSync.mock.calls[0][0]).toBe('cosign');
    expect(args.slice(0, 2)).toEqual(['sign-blob', '--yes']);
    expect(args).toEqual(expect.arrayContaining(['--certificate-identity', 'id', '--certificate-oidc-issuer', 'iss']));
    cp.execFileSync.mockImplementationOnce(() => { throw new Error('ENOENT'); });
    expect(signSbom('/x/bom.json')).toBeNull();
  });

  it('cosign verification needs both sidecars and a passing cosign', () => {
    const root = tmp();
    const sbom = join(root, 'bom.json');
    writeFileSync(sbom, '{}');
    expect(verifySbomSignature(sbom)).toBe(false);
    writeFileSync(`${sbom}.sig`, 'sig');
    writeFileSync(`${sbom}.pem`, 'pem');
    // No expected signer: any Sigstore identity could have signed it.
    expect(verifySbomSignature(sbom)).toBe(false);
    expect(cp.execFileSync).not.toHaveBeenCalled();
    const signer = { identity: 'https://github.com/o/r/.github/workflows/release.yml@refs/heads/main', issuer: 'https://token.actions.githubusercontent.com' };
    expect(verifySbomSignature(sbom, signer)).toBe(true);
    const args = cp.execFileSync.mock.calls[0][1] as string[];
    expect(args[0]).toBe('verify-blob');
    expect(args).toContain('--certificate-identity');
    expect(args[args.indexOf('--certificate-identity') + 1]).toBe(signer.identity);
    expect(args[args.indexOf('--certificate-oidc-issuer') + 1]).toBe(signer.issuer);
    expect(args.join(' ')).not.toContain('regexp');
    cp.execFileSync.mockImplementationOnce(() => { throw new Error('bad sig'); });
    expect(verifySbomSignature(sbom, signer)).toBe(false);
  });
});
