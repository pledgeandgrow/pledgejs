import { mkdirSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSigningPublicKey, verifyBuildIntegrity, writeBuildIntegrity } from './build-integrity';

const SEED = '11'.repeat(32);
let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
function out(): string {
  const d = mkdtempSync(join(tmpdir(), 'pledge-bi-'));
  dirs.push(d);
  mkdirSync(join(d, 'server'), { recursive: true });
  mkdirSync(join(d, 'client'), { recursive: true });
  writeFileSync(join(d, 'server', 'route-orders.js'), 'export default 1');
  writeFileSync(join(d, 'client', 'runtime.js'), 'console.log(1)');
  writeFileSync(join(d, 'index.html'), '<html></html>');
  return d;
}

describe('build integrity (goal 153)', () => {
  it('a clean build verifies', () => {
    const d = out();
    writeBuildIntegrity(d, {});
    expect(verifyBuildIntegrity(d, { env: {} })).toMatchObject({ ok: true, signed: false });
  });
  it('one tampered server file fails verification', () => {
    const d = out();
    writeBuildIntegrity(d, {});
    writeFileSync(join(d, 'server', 'route-orders.js'), 'export default 2; fetch("https://evil")');
    const r = verifyBuildIntegrity(d, { env: {} });
    expect(r.ok).toBe(false);
    expect(r.changed).toEqual(['server/route-orders.js']);
  });
  it('missing and planted executable files fail; runtime files are ignored', () => {
    const d = out();
    writeBuildIntegrity(d, {});
    unlinkSync(join(d, 'index.html'));
    writeFileSync(join(d, 'server', 'backdoor.js'), 'x');
    writeFileSync(join(d, 'csp-reports.json'), '{}');
    writeFileSync(join(d, 'notes.txt'), 'harmless');
    const r = verifyBuildIntegrity(d, { env: {} });
    expect(r.missing).toEqual(['index.html']);
    expect(r.added).toEqual(['server/backdoor.js']);
  });
  it('reports the CLI writes after a build neither break nor enter the record; scripts beside them still fail', () => {
    const d = out();
    // A report from an earlier run is present when the build records the tree.
    mkdirSync(join(d, 'report'), { recursive: true });
    writeFileSync(join(d, 'report', 'report.json'), '{"old":true}');
    expect(Object.keys(writeBuildIntegrity(d, {}).files).sort()).toEqual(['client/runtime.js', 'index.html', 'server/route-orders.js']);
    // pledge report / privacy / attest run after the build.
    for (const f of ['report/report.json', 'report/report.html', 'report/diff.md', 'privacy-manifest.json', '__pledge__/attestation.json']) writeFileSync(join(d, f), 'new');
    expect(verifyBuildIntegrity(d, { env: {} })).toMatchObject({ ok: true, added: [], changed: [] });
    // Only those names and document types: a script in the same folder is refused.
    writeFileSync(join(d, 'report', 'x.js'), 'x');
    writeFileSync(join(d, 'report', 'nested.json.js'), 'x');
    expect(verifyBuildIntegrity(d, { env: {} }).added).toEqual(['report/nested.json.js', 'report/x.js']);
  });
  it('signed records verify, a re-signed record from another key is refused with trusted keys', () => {
    const d = out();
    writeBuildIntegrity(d, { PLEDGE_BUILD_SIGN_KEY: SEED });
    const pk = buildSigningPublicKey(SEED);
    expect(verifyBuildIntegrity(d, { env: { PLEDGE_BUILD_TRUSTED_KEYS: pk } })).toMatchObject({ ok: true, signed: true, signatureValid: true, trustedSigner: true });
    // attacker rewrites a file and re-signs with their own key
    writeFileSync(join(d, 'client', 'runtime.js'), 'steal()');
    writeBuildIntegrity(d, { PLEDGE_BUILD_SIGN_KEY: '22'.repeat(32) });
    const r = verifyBuildIntegrity(d, { env: { PLEDGE_BUILD_TRUSTED_KEYS: pk } });
    expect(r.ok).toBe(false);
    expect(r.trustedSigner).toBe(false);
  });
  it('an unsigned record is refused when trusted keys are configured', () => {
    const d = out();
    writeBuildIntegrity(d, {});
    expect(verifyBuildIntegrity(d, { env: { PLEDGE_BUILD_TRUSTED_KEYS: buildSigningPublicKey(SEED) } }).ok).toBe(false);
  });
  it('a forged hash in an edited record breaks the signature', () => {
    const d = out();
    const rec = writeBuildIntegrity(d, { PLEDGE_BUILD_SIGN_KEY: SEED });
    writeFileSync(join(d, 'client', 'runtime.js'), 'steal()');
    rec.files['client/runtime.js'] = 'ab'.repeat(32);
    writeFileSync(join(d, '__pledge__', 'build-integrity.json'), JSON.stringify(rec));
    expect(verifyBuildIntegrity(d, { env: {} }).signatureValid).toBe(false);
  });
});
