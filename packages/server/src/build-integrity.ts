/**
 * `pledge start --verify` (ROADMAP-2 goal 153).
 *
 * `pledge build` finishes by hashing every file of the build output into
 * `<outDir>/__pledge__/build-integrity.json` (sha256 per file). With
 * `PLEDGE_BUILD_SIGN_KEY` (hex Ed25519 seed, 32 bytes) set the file is
 * signed. At startup `verifyBuildIntegrity` re-hashes the tree and refuses
 * to serve when a file changed, went missing, or an executable file
 * (.js/.mjs/.cjs/.html/.json) appeared that the build did not write.
 *
 * Trust: with `PLEDGE_BUILD_TRUSTED_KEYS` (comma-separated hex public keys)
 * the signer must be one of them. Without trusted keys the check proves the
 * tree matches its own record (catches partial tampering and corrupted
 * deploys), not who produced it — an attacker who can rewrite every file
 * can rewrite the record too. pledgepack's own `.pledge-manifest.json`
 * (BLAKE3-derived key, verified by `pledge verify-dist`) is listed like any
 * other file.
 */
import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const BUILD_INTEGRITY_FILE = '__pledge__/build-integrity.json';
export const BUILD_SIGN_KEY_ENV = 'PLEDGE_BUILD_SIGN_KEY';
export const BUILD_TRUSTED_KEYS_ENV = 'PLEDGE_BUILD_TRUSTED_KEYS';

/** Not part of the deployed bundle: rewritten at run time or by tooling. */
const RUNTIME_FILES = new Set([BUILD_INTEGRITY_FILE, 'csp-reports.json']);

/**
 * Documents the CLI writes into the out dir after a build (`pledge report`,
 * `pledge privacy`, `pledge report attest`). The server never loads them
 * (it serves the attestation only with `publishAttestation`), so they are neither recorded nor refused: exact names and document
 * extensions only, so a script dropped next to them is still refused.
 */
const TOOLING_OUTPUT_RE = /^(?:report\/[\w.-]+\.(?:json|md|html)|privacy-manifest\.(?:json|md)|__pledge__\/(?:attestation|public-files)\.json)$/;

const notRecorded = (rel: string) => RUNTIME_FILES.has(rel) || TOOLING_OUTPUT_RE.test(rel);
const EXECUTABLE_RE = /\.(m?js|cjs|html?|json)$/i;

export interface BuildIntegrity {
  version: 1;
  files: Record<string, string>;
  signature?: string;
  public_key?: string;
}

function listFiles(dir: string, base = dir, out: string[] = []): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const n of names.sort()) {
    const p = join(dir, n);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) {
      out.push(`${p.slice(base.length + 1).split(/[\\/]/).join('/')}\0symlink`);
    } else if (st.isDirectory()) listFiles(p, base, out);
    else if (st.isFile()) out.push(p.slice(base.length + 1).split(/[\\/]/).join('/'));
  }
  return out;
}

function payload(files: Record<string, string>): Buffer {
  const keys = Object.keys(files).sort();
  return Buffer.from(`pledge-build-integrity-v1\n${keys.map((k) => `${files[k]}  ${k}`).join('\n')}\n`, 'utf-8');
}

function keyFromSeed(seedHex: string) {
  if (!/^[0-9a-f]{64}$/i.test(seedHex.trim())) throw new Error(`${BUILD_SIGN_KEY_ENV} must be a 32-byte hex Ed25519 seed`);
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seedHex.trim(), 'hex')]);
  return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

/** Hex public key for a seed (for PLEDGE_BUILD_TRUSTED_KEYS). */
export function buildSigningPublicKey(seedHex: string): string {
  const jwk = createPublicKey(keyFromSeed(seedHex)).export({ format: 'jwk' }) as { x: string };
  return Buffer.from(jwk.x, 'base64url').toString('hex');
}

/** Hashes the whole out dir and writes the record (signed when a key is configured). */
export function writeBuildIntegrity(outDirAbs: string, env: NodeJS.ProcessEnv = process.env): BuildIntegrity {
  const files: Record<string, string> = {};
  for (const rel of listFiles(outDirAbs)) {
    if (rel.endsWith('\0symlink')) throw new Error(`build output contains a symlink: ${rel.slice(0, -8)}`);
    if (notRecorded(rel)) continue;
    files[rel] = createHash('sha256').update(readFileSync(join(outDirAbs, rel))).digest('hex');
  }
  const record: BuildIntegrity = { version: 1, files };
  const seed = env[BUILD_SIGN_KEY_ENV];
  if (seed) {
    record.signature = edSign(null, payload(files), keyFromSeed(seed)).toString('hex');
    record.public_key = buildSigningPublicKey(seed);
  }
  mkdirSync(join(outDirAbs, '__pledge__'), { recursive: true });
  writeFileSync(join(outDirAbs, BUILD_INTEGRITY_FILE), JSON.stringify(record, null, 2) + '\n', 'utf-8');
  return record;
}

export interface BuildVerifyReport {
  ok: boolean;
  missingRecord: boolean;
  signed: boolean;
  signatureValid: boolean | null;
  trustedSigner: boolean | null;
  changed: string[];
  missing: string[];
  added: string[];
  errors: string[];
}

export function verifyBuildIntegrity(
  outDirAbs: string,
  opts: { requireSignature?: boolean; env?: NodeJS.ProcessEnv } = {},
): BuildVerifyReport {
  const env = opts.env ?? process.env;
  const report: BuildVerifyReport = {
    ok: false, missingRecord: false, signed: false, signatureValid: null, trustedSigner: null,
    changed: [], missing: [], added: [], errors: [],
  };
  const recPath = join(outDirAbs, BUILD_INTEGRITY_FILE);
  if (!existsSync(recPath)) {
    report.missingRecord = true;
    report.errors.push(`no ${BUILD_INTEGRITY_FILE} in the build output — rebuild with "pledge build"`);
    return report;
  }
  let rec: BuildIntegrity;
  try {
    rec = JSON.parse(readFileSync(recPath, 'utf-8')) as BuildIntegrity;
    if (rec.version !== 1 || typeof rec.files !== 'object' || rec.files === null) throw new Error('unsupported record');
    for (const [k, v] of Object.entries(rec.files)) if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v) || k.includes('..')) throw new Error(`bad entry ${k.slice(0, 80)}`);
  } catch (err) {
    report.errors.push(`${BUILD_INTEGRITY_FILE} is unreadable: ${err instanceof Error ? err.message : String(err)}`);
    return report;
  }
  const trusted = (env[BUILD_TRUSTED_KEYS_ENV] ?? '').split(/[,\s]+/).map((k) => k.trim().toLowerCase()).filter((k) => /^[0-9a-f]{64}$/.test(k));
  if (rec.signature !== undefined) {
    report.signed = true;
    try {
      const pk = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(String(rec.public_key), 'hex').toString('base64url') }, format: 'jwk' });
      report.signatureValid = edVerify(null, payload(rec.files), pk, Buffer.from(rec.signature, 'hex'));
    } catch {
      report.signatureValid = false;
    }
    if (!report.signatureValid) report.errors.push('build-integrity signature does not verify');
    if (trusted.length) {
      report.trustedSigner = trusted.includes(String(rec.public_key).toLowerCase());
      if (!report.trustedSigner) report.errors.push(`signer ${String(rec.public_key).slice(0, 16)}… is not in ${BUILD_TRUSTED_KEYS_ENV}`);
    }
  } else if (trusted.length || opts.requireSignature) {
    report.errors.push(`build-integrity record is unsigned but a signed build is required (set ${BUILD_SIGN_KEY_ENV} at build time)`);
  }
  const seen = new Set<string>();
  for (const rel of listFiles(outDirAbs)) {
    if (rel.endsWith('\0symlink')) {
      report.added.push(rel.slice(0, -8));
      continue;
    }
    if (notRecorded(rel)) continue;
    seen.add(rel);
    const want = rec.files[rel];
    if (want === undefined) {
      if (EXECUTABLE_RE.test(rel)) report.added.push(rel);
      continue;
    }
    const got = createHash('sha256').update(readFileSync(join(outDirAbs, rel))).digest('hex');
    if (got !== want) report.changed.push(rel);
  }
  for (const rel of Object.keys(rec.files)) if (!seen.has(rel)) report.missing.push(rel);
  for (const f of report.changed) report.errors.push(`changed: ${f}`);
  for (const f of report.missing) report.errors.push(`missing: ${f}`);
  for (const f of report.added) report.errors.push(`not written by the build: ${f}`);
  report.ok = report.errors.length === 0;
  return report;
}
