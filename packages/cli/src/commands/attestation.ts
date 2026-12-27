/**
 * Attestation: links a signed compliance report to the build that runs.
 *
 * A reviewer signs the digest of `report.json` (the sign-off block of
 * report.html shows it). `pledge report attest` writes
 * `<outDir>/__pledge__/attestation.json`, deployed with the build, binding:
 *
 *   - that report digest,
 *   - the build digest: one SHA-256 over the build's integrity record
 *     (`__pledge__/build-integrity.json`, the per-file hashes `pledge build`
 *     writes and `pledge start --verify` checks),
 *   - the commit.
 *
 * With `PLEDGE_BUILD_SIGN_KEY` set it is signed with the same Ed25519 key as
 * the build. `pledge report deployed` then checks a deployed copy: the files
 * match their record, the record is the attested build, the attestation's
 * signature holds (and its signer is trusted, with PLEDGE_BUILD_TRUSTED_KEYS),
 * and, given `--digest`, the attested report is the one that was signed.
 *
 * Without a signature the attestation proves consistency, not origin:
 * someone able to rewrite every file can rewrite the attestation too. Sign
 * builds where that matters.
 */
import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BUILD_INTEGRITY_FILE, BUILD_SIGN_KEY_ENV, BUILD_TRUSTED_KEYS_ENV, buildSigningPublicKey, verifyBuildIntegrity } from 'pledgestack-server';
import type { ComplianceReport } from './compliance-report';

export const ATTESTATION_FILE = '__pledge__/attestation.json';
/** URL → SHA-256 of every file browsers download as-is; published beside the attestation. */
export const PUBLIC_FILES_FILE = '__pledge__/public-files.json';
/** Where `publishAttestation: true` serves the two documents. */
export const WELL_KNOWN_ATTESTATION = '/.well-known/pledge-attestation.json';
export const WELL_KNOWN_PUBLIC_FILES = '/.well-known/pledge-public-files.json';
export const ATTESTATION_SCHEMA = 'pledge-attestation/v1';

export interface Attestation {
  schema: typeof ATTESTATION_SCHEMA;
  app: string;
  version: string | null;
  commit: { sha: string; dirty: boolean } | null;
  report: { schema: string; digest: string; errors: number; warnings: number };
  build: { digest: string; files: number };
  /**
   * The files browsers download as they are built (client bundles, public/),
   * by URL: what someone outside can check (`pledge report verify --url`).
   * Pages are rendered per request and server code never leaves the server.
   */
  public?: { digest: string; files: number };
  createdAt: string;
  /** Ed25519 over the canonical form of every field above (hex), with the signer's public key. */
  signature?: string;
  publicKey?: string;
}

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

/** One digest for a build: SHA-256 over its integrity record's sorted `hash  path` lines. */
export function buildDigest(files: Record<string, string>): string {
  const lines = Object.keys(files).sort().map((k) => `${files[k]}  ${k}`);
  return `sha256:${createHash('sha256').update(`pledge-attestation-build-v1\n${lines.join('\n')}\n`).digest('hex')}`;
}

/**
 * The build's files that are served unchanged at a fixed URL, with their
 * hashes: `client/<x>` at `/__pledge__/client/<x>`, `public/<x>` at `/<x>`.
 * Precompressed twins (.br, .gz) are the same content and are left out.
 */
export function publicFiles(files: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [rel, hash] of Object.entries(files)) {
    if (/\.(br|gz)$/.test(rel) || /(^|\/)\./.test(rel.replace(/^public\/\.well-known\//, 'public/'))) continue;
    if (rel.startsWith('client/')) out[`/__pledge__/${rel}`] = hash;
    else if (rel.startsWith('public/')) out[`/${rel.slice('public/'.length)}`] = hash;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function publicFilesDigest(files: Record<string, string>): string {
  const lines = Object.keys(files).sort().map((u) => `${files[u]}  ${u}`);
  return `sha256:${createHash('sha256').update(`pledge-attestation-public-v1\n${lines.join('\n')}\n`).digest('hex')}`;
}

/** JSON with sorted keys at every level: the same bytes for the same content. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function signedPayload(a: Attestation): Buffer {
  const { signature: _s, publicKey: _p, ...rest } = a;
  return Buffer.from(`pledge-attestation-v1\n${canonical(rest)}`, 'utf-8');
}

function privateKey(seedHex: string) {
  if (!/^[0-9a-f]{64}$/i.test(seedHex.trim())) throw new Error(`${BUILD_SIGN_KEY_ENV} must be a 32-byte hex Ed25519 seed`);
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seedHex.trim(), 'hex')]);
  return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

function readRecordFiles(outDirAbs: string): Record<string, string> {
  return (JSON.parse(readFileSync(join(outDirAbs, BUILD_INTEGRITY_FILE), 'utf8')) as { files: Record<string, string> }).files;
}

/**
 * Writes the attestation for the build in `outDirAbs` and the report whose
 * report.json has `reportDigest`. Refuses when the build is missing its
 * integrity record or changed since it was built.
 */
export function writeAttestation(outDirAbs: string, report: ComplianceReport, reportDigest: string, env: NodeJS.ProcessEnv = process.env, now = new Date()): Attestation {
  const check = verifyBuildIntegrity(outDirAbs, { env: { ...env, [BUILD_TRUSTED_KEYS_ENV]: '' } });
  if (!check.ok) {
    throw new Error(check.missingRecord ? 'no build to attest: run `pledge build` first' : `the build changed since \`pledge build\`; rebuild before attesting (${check.errors.slice(0, 3).join('; ')})`);
  }
  const files = readRecordFiles(outDirAbs);
  const attestation: Attestation = {
    schema: ATTESTATION_SCHEMA,
    app: report.app,
    version: report.version,
    commit: report.commit,
    report: { schema: report.schema, digest: reportDigest, errors: report.counts.errors, warnings: report.counts.warnings },
    build: { digest: buildDigest(files), files: Object.keys(files).length },
    createdAt: now.toISOString(),
  };
  const served = publicFiles(files);
  attestation.public = { digest: publicFilesDigest(served), files: Object.keys(served).length };
  const seed = env[BUILD_SIGN_KEY_ENV];
  if (seed) {
    attestation.signature = edSign(null, signedPayload(attestation), privateKey(seed)).toString('hex');
    attestation.publicKey = buildSigningPublicKey(seed);
  }
  const target = join(outDirAbs, ATTESTATION_FILE);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(attestation, null, 2)}\n`);
  writeFileSync(join(outDirAbs, PUBLIC_FILES_FILE), `${JSON.stringify({ schema: 'pledge-public-files/v1', files: served }, null, 2)}\n`);
  return attestation;
}

export interface DeployedCheck {
  ok: boolean;
  attestation: Attestation | null;
  checks: Array<{ ok: boolean; text: string }>;
}

/** Checks a deployed build directory against the attestation it carries. */
export function checkDeployed(dirAbs: string, opts: { digest?: string; env?: NodeJS.ProcessEnv } = {}): DeployedCheck {
  const env = opts.env ?? process.env;
  const checks: DeployedCheck['checks'] = [];
  const done = (attestation: Attestation | null): DeployedCheck => ({ ok: checks.every((c) => c.ok), attestation, checks });

  const path = join(dirAbs, ATTESTATION_FILE);
  if (!existsSync(path)) {
    checks.push({ ok: false, text: `no ${ATTESTATION_FILE}: run \`pledge report attest\` after \`pledge build\`, and deploy the build with it` });
    return done(null);
  }
  let a: Attestation;
  try {
    a = JSON.parse(readFileSync(path, 'utf8')) as Attestation;
    if (a.schema !== ATTESTATION_SCHEMA || !DIGEST_RE.test(a.report?.digest) || !DIGEST_RE.test(a.build?.digest)) throw new Error('not a pledge-attestation/v1 document');
  } catch (e) {
    checks.push({ ok: false, text: `${ATTESTATION_FILE} is unreadable: ${(e as Error).message}` });
    return done(null);
  }

  // Who vouches for it.
  const trusted = (env[BUILD_TRUSTED_KEYS_ENV] ?? '').split(/[,\s]+/).map((k) => k.trim().toLowerCase()).filter((k) => /^[0-9a-f]{64}$/.test(k));
  if (a.signature) {
    let valid = false;
    try {
      const pk = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(String(a.publicKey), 'hex').toString('base64url') }, format: 'jwk' });
      valid = edVerify(null, signedPayload(a), pk, Buffer.from(a.signature, 'hex'));
    } catch {
      valid = false;
    }
    checks.push({ ok: valid, text: valid ? `attestation signed by ${String(a.publicKey).slice(0, 16)}…` : 'attestation signature does not verify: it was edited after signing' });
    if (valid && trusted.length) {
      const ok = trusted.includes(String(a.publicKey).toLowerCase());
      checks.push({ ok, text: ok ? `signer is in ${BUILD_TRUSTED_KEYS_ENV}` : `signer ${String(a.publicKey).slice(0, 16)}… is not in ${BUILD_TRUSTED_KEYS_ENV}` });
    }
  } else if (trusted.length) {
    checks.push({ ok: false, text: `attestation is unsigned but ${BUILD_TRUSTED_KEYS_ENV} requires a signed one (set ${BUILD_SIGN_KEY_ENV} when attesting)` });
  } else {
    checks.push({ ok: true, text: `attestation is unsigned: it proves consistency, not who produced it (set ${BUILD_SIGN_KEY_ENV} to sign)` });
  }

  // The files are the ones the build recorded, and that record is the attested build.
  const integrity = verifyBuildIntegrity(dirAbs, { env: { ...env, [BUILD_TRUSTED_KEYS_ENV]: '' } });
  if (!integrity.ok) {
    checks.push({ ok: false, text: `the deployed files do not match their build record: ${integrity.errors.slice(0, 5).join('; ')}${integrity.errors.length > 5 ? '; …' : ''}` });
  } else {
    const files = readRecordFiles(dirAbs);
    const digest = buildDigest(files);
    checks.push(
      digest === a.build.digest
        ? { ok: true, text: `the deployed files are the attested build (${Object.keys(files).length} files, ${digest.slice(0, 19)}…)` }
        : { ok: false, text: `the deployed build is not the attested one (${digest.slice(0, 19)}… instead of ${a.build.digest.slice(0, 19)}…)` },
    );
  }

  // The attested report is the one that was signed.
  if (opts.digest) {
    const ok = opts.digest.trim().toLowerCase() === a.report.digest;
    checks.push({ ok, text: ok ? 'the attested report is the signed one' : `the attested report (${a.report.digest.slice(0, 19)}…) is not the signed one (${opts.digest.slice(0, 19)}…)` });
  } else {
    checks.push({ ok: true, text: `attested report ${a.report.digest} (pass --digest with the signed digest to compare)` });
  }
  return done(a);
}

export interface PublishedCheck {
  ok: boolean;
  attestation: Attestation | null;
  checks: Array<{ ok: boolean; text: string }>;
  /** URLs whose served bytes differ from the attested build (or that failed). */
  mismatched: string[];
}

function verifySignature(a: Attestation, trusted: string[]): Array<{ ok: boolean; text: string }> {
  const out: Array<{ ok: boolean; text: string }> = [];
  if (!a.signature) {
    out.push(trusted.length ? { ok: false, text: 'the attestation is unsigned, but a signer was required' } : { ok: true, text: 'the attestation is unsigned: it proves consistency, not who produced it' });
    return out;
  }
  let valid = false;
  try {
    const pk = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(String(a.publicKey), 'hex').toString('base64url') }, format: 'jwk' });
    valid = edVerify(null, signedPayload(a), pk, Buffer.from(a.signature, 'hex'));
  } catch {
    valid = false;
  }
  out.push({ ok: valid, text: valid ? `attestation signed by ${String(a.publicKey).slice(0, 16)}…` : 'attestation signature does not verify: it was edited after signing' });
  if (valid && trusted.length) {
    const ok = trusted.includes(String(a.publicKey).toLowerCase());
    out.push({ ok, text: ok ? 'the signer is the expected key' : `signer ${String(a.publicKey).slice(0, 16)}… is not the expected key` });
  }
  return out;
}

/**
 * Checks a live site from outside: its published attestation (signature,
 * signer, report digest) and every file browsers download, fetched and
 * hashed. What it cannot check: pages are rendered per request, and the
 * server's code never leaves the server.
 */
export async function checkPublished(site: string, opts: { digest?: string; keys?: string[]; fetchImpl?: typeof fetch } = {}): Promise<PublishedCheck> {
  const f = opts.fetchImpl ?? fetch;
  const checks: PublishedCheck['checks'] = [];
  const mismatched: string[] = [];
  const base = new URL(site);
  const get = async (path: string) => {
    const res = await f(new URL(path, base), { headers: { 'accept-encoding': 'identity' }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };
  let a: Attestation;
  let listed: Record<string, string>;
  try {
    a = JSON.parse((await get(WELL_KNOWN_ATTESTATION)).toString('utf8')) as Attestation;
    if (a.schema !== ATTESTATION_SCHEMA || !DIGEST_RE.test(a.report?.digest) || !a.public || !DIGEST_RE.test(a.public.digest)) throw new Error('not a pledge-attestation/v1 document with public files');
    listed = (JSON.parse((await get(WELL_KNOWN_PUBLIC_FILES)).toString('utf8')) as { files: Record<string, string> }).files;
    if (!listed || typeof listed !== 'object' || Object.values(listed).some((h) => typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h))) throw new Error('the public file list is not a pledge-public-files/v1 document');
  } catch (e) {
    checks.push({ ok: false, text: `no published attestation at ${base.origin}${WELL_KNOWN_ATTESTATION}: ${(e as Error).message} (publishAttestation: true in the config, then pledge report attest)` });
    return { ok: false, attestation: null, checks, mismatched };
  }
  checks.push(...verifySignature(a, (opts.keys ?? []).map((k) => k.trim().toLowerCase()).filter((k) => /^[0-9a-f]{64}$/.test(k))));
  const listDigest = publicFilesDigest(listed);
  if (listDigest !== a.public.digest) {
    checks.push({ ok: false, text: 'the published file list is not the attested one' });
    return { ok: false, attestation: a, checks, mismatched };
  }
  for (const [url, want] of Object.entries(listed)) {
    if (!url.startsWith('/') || url.startsWith('//')) {
      mismatched.push(url);
      continue;
    }
    try {
      const got = createHash('sha256').update(await get(url)).digest('hex');
      if (got !== want) mismatched.push(url);
    } catch {
      mismatched.push(url);
    }
  }
  checks.push(
    mismatched.length
      ? { ok: false, text: `${mismatched.length} of ${Object.keys(listed).length} downloaded files differ from the attested build: ${mismatched.slice(0, 5).join(', ')}${mismatched.length > 5 ? ', …' : ''}` }
      : { ok: true, text: `all ${Object.keys(listed).length} files browsers download match the attested build` },
  );
  if (opts.digest) {
    const ok = opts.digest.trim().toLowerCase() === a.report.digest;
    checks.push({ ok, text: ok ? 'the attested report is the signed one' : `the attested report (${a.report.digest.slice(0, 19)}…) is not the signed one` });
  } else checks.push({ ok: true, text: `attested report ${a.report.digest}` });
  checks.push({ ok: true, text: 'not checkable from outside: pages (rendered per request) and the server code' });
  return { ok: checks.every((c) => c.ok), attestation: a, checks, mismatched };
}
