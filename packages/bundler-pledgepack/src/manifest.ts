import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { createPublicKey, verify as cryptoVerify } from 'node:crypto';

/**
 * Validation for PledgePack's `__pledge_ps_manifest.json` (RouteManifest,
 * crates/adapter-pledgestack). Two consumption modes:
 *
 *   - `validateRouteManifest` — pure structural check used by `pledge start`
 *     to fail closed on a corrupt or tampered build manifest, and by
 *     `loadManifest` to filter unsafe entries before they reach a `join()`.
 *   - `isSafeManifestFile` — path-safety check on `file` entries. A tampered
 *     manifest is attacker-writable input (`node_modules` lifecycle scripts
 *     can reach `.pledge/`): `file: "../../../x"` would otherwise escape
 *     `serverOutDir` via resolveProductionPath.
 *
 * Signature verification (PP-10): when `PLEDGE_DIST_SIGN_KEY` was set at
 * build time PledgePack emits `signature` + `public_key` envelope fields —
 * an Ed25519 signature over the canonical JSON form (sorted keys, compact;
 * `canonical_json` in pledgepack's core::security — DO NOT change the
 * canonicalization without matching it there). Verification policy:
 *   - `PLEDGE_DIST_TRUSTED_KEYS` set (comma-separated hex keys): the signer
 *     key must be in the set AND the signature must verify — else error.
 *   - no trusted keys: a valid signature is reported as "self-signed,
 *     integrity-only" (warning); an invalid one is still an error.
 *   - strict mode + trusted keys configured + manifest unsigned → error.
 */

export const EXPECTED_MANIFEST_SCHEMA_VERSION = 1;

/** Shared trust env with pledgepack's `verify-dist` (DIST_TRUSTED_KEYS_ENV). */
export const MANIFEST_TRUSTED_KEYS_ENV = 'PLEDGE_DIST_TRUSTED_KEYS';

/**
 * Canonical JSON — must byte-match pledgepack_core::security::canonical_json:
 * object keys sorted recursively, compact, primitives via JSON.stringify.
 */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/** Parses `PLEDGE_DIST_TRUSTED_KEYS` — comma/space-separated hex ed25519 keys. */
function manifestTrustedKeys(): string[] {
  const raw = process.env[MANIFEST_TRUSTED_KEYS_ENV] ?? '';
  return raw
    .split(/[,\s]+/)
    .map((k) => k.trim().toLowerCase())
    .filter((k) => /^[0-9a-f]{64}$/.test(k));
}

/** Verifies the `signature`/`public_key` envelope, mutating errors/warnings. */
function checkManifestSignature(
  m: Record<string, unknown>,
  strict: boolean,
  errors: string[],
  warnings: string[],
): void {
  const trusted = manifestTrustedKeys();
  const sig = m.signature;
  if (sig === undefined) {
    if (strict && trusted.length > 0) {
      errors.push(
        `manifest is unsigned but ${MANIFEST_TRUSTED_KEYS_ENV} is configured — ` +
          'a signed build is required; rebuild with PLEDGE_DIST_SIGN_KEY set',
      );
    }
    return;
  }
  const pk = m.public_key;
  if (typeof sig !== 'string' || !/^[0-9a-f]{128}$/i.test(sig)) {
    errors.push('"signature" is not a 64-byte hex ed25519 signature');
    return;
  }
  if (typeof pk !== 'string' || !/^[0-9a-f]{64}$/i.test(pk)) {
    errors.push('"signature" present but "public_key" is missing or not a 32-byte hex key');
    return;
  }

  const { signature: _s, public_key: _p, ...unsigned } = m;
  const canonical = canonicalJson(unsigned);
  let valid = false;
  try {
    const key = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(pk, 'hex').toString('base64url') },
      format: 'jwk',
    });
    valid = cryptoVerify(null, Buffer.from(canonical, 'utf8'), key, Buffer.from(sig, 'hex'));
  } catch {
    valid = false;
  }
  if (!valid) {
    errors.push('manifest signature does not verify — the route table was tampered with or mis-signed');
    return;
  }
  if (trusted.length > 0) {
    if (!trusted.includes(pk.toLowerCase())) {
      errors.push(
        `manifest signer ${pk.slice(0, 16)}… is not in ${MANIFEST_TRUSTED_KEYS_ENV} — refusing to trust it`,
      );
    }
  } else {
    warnings.push(
      'manifest signature verifies but only self-signed integrity is proven — ' +
        `set ${MANIFEST_TRUSTED_KEYS_ENV} to pin which builds you trust`,
    );
  }
}

export interface ManifestValidation {
  /** Structural problems that make the manifest untrustworthy. */
  errors: string[];
  /** Issues worth surfacing but safe to proceed past. */
  warnings: string[];
  /** True when no errors were found (warnings don't block). */
  ok: boolean;
}

/**
 * Whether a manifest `file` entry is a clean relative path — the single
 * guard every consumer must pass before joining it into the output dir.
 * Rejects: `..` segments, absolute paths (either OS), drive letters, NUL,
 * control chars, and empty strings.
 */
export function isSafeManifestFile(file: unknown): file is string {
  if (typeof file !== 'string' || file.length === 0 || file.length > 4096) return false;
  // eslint-disable-next-line no-control-regex -- deliberately rejecting control chars
  if (/[\x00-\x1f\x7f]/.test(file)) return false;
  if (isAbsolute(file)) return false;
  if (/^[A-Za-z]:/.test(file)) return false;
  // Split on either separator — a "\\" in a posix-style path is still a
  // separator on Windows where this manifest is also consumed.
  const segments = file.split(/[\\/]+/);
  return segments.every((s) => s !== '..' && s !== '');
}

/**
 * Validates the parsed manifest object. Strict on structure (entry `file`
 * fields must be safe relative paths).
 *
 * Schema-version policy differs by caller:
 *   - `strict: false` (runtime resolution) — newer-but-well-formed schema is
 *     "unknown, proceed cautiously" per the producer contract; warn only.
 *   - `strict: true` (`pledge start`) — a newer schema means this binary
 *     can't trust the route table it was built against: fail closed.
 *   A missing/older version suggests a stale binary either way → warning.
 */
export function validateRouteManifest(raw: unknown, opts: { strict?: boolean } = {}): ManifestValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { errors: ['manifest is not a JSON object'], warnings, ok: false };
  }
  const m = raw as Record<string, unknown>;

  const schemaVersion = m.schema_version;
  if (schemaVersion === undefined) {
    warnings.push(
      'no schema_version field — likely produced by a PledgePack older than ' +
        'schema versioning; consider upgrading PledgePack',
    );
  } else if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 0) {
    errors.push(`schema_version must be a non-negative integer, got ${JSON.stringify(schemaVersion)}`);
  } else if (schemaVersion > EXPECTED_MANIFEST_SCHEMA_VERSION) {
    const msg =
      `schema_version ${schemaVersion} is newer than this adapter understands ` +
      `(${EXPECTED_MANIFEST_SCHEMA_VERSION}) — the manifest was built by an incompatible ` +
      'PledgePack; upgrade pledgestack-bundler-pledgepack or rebuild with a matching version';
    if (opts.strict) errors.push(msg);
    else warnings.push(`${msg}; proceeding cautiously`);
  } else if (schemaVersion < EXPECTED_MANIFEST_SCHEMA_VERSION) {
    warnings.push(
      `schema_version ${schemaVersion} is older than expected (${EXPECTED_MANIFEST_SCHEMA_VERSION}) — ` +
        'your PledgePack binary may be out of date',
    );
  }

  for (const field of ['frontend', 'api', 'backend', 'middleware'] as const) {
    const value = m[field];
    if (value === undefined) {
      if (field !== 'middleware') {
        warnings.push(`missing "${field}" array — treating as empty`);
      }
      continue;
    }
    if (!Array.isArray(value)) {
      errors.push(`"${field}" must be an array, got ${typeof value}`);
      continue;
    }
    value.forEach((entry, i) => {
      if (typeof entry !== 'object' || entry === null) {
        errors.push(`"${field}"[${i}] is not an object`);
        return;
      }
      const e = entry as Record<string, unknown>;
      if ('file' in e && !isSafeManifestFile(e.file)) {
        errors.push(
          `"${field}"[${i}].file is not a safe relative path: ${JSON.stringify(e.file)?.slice(0, 120)}`,
        );
      }
      if ('path' in e && typeof e.path !== 'string') {
        errors.push(`"${field}"[${i}].path must be a string`);
      }
    });
  }

  for (const field of ['server_entry', 'root_layout', 'not_found', 'global_error'] as const) {
    const value = m[field];
    if (value !== undefined && value !== null && !isSafeManifestFile(value)) {
      errors.push(`"${field}" is not a safe relative path: ${JSON.stringify(value)?.slice(0, 120)}`);
    }
  }

  checkManifestSignature(m, opts.strict === true, errors, warnings);

  return { errors, warnings, ok: errors.length === 0 };
}

/**
 * Reads + validates the manifest file at `manifestPath`. Returns the
 * validation result plus the parsed object when structurally sound.
 */
export function validateManifestFile(
  manifestPath: string,
  opts: { strict?: boolean } = {},
): ManifestValidation & { manifest?: Record<string, unknown> } {
  if (!existsSync(manifestPath)) {
    return { errors: [`manifest not found at ${manifestPath}`], warnings: [], ok: false };
  }
  let raw: string;
  try {
    raw = readFileSync(manifestPath, 'utf-8');
  } catch (err) {
    return {
      errors: [`could not read manifest: ${err instanceof Error ? err.message : String(err)}`],
      warnings: [],
      ok: false,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      errors: [`manifest is not valid JSON: ${err instanceof Error ? err.message : String(err)}`],
      warnings: [],
      ok: false,
    };
  }
  const result = validateRouteManifest(parsed, opts);
  return { ...result, manifest: result.ok ? (parsed as Record<string, unknown>) : undefined };
}

/**
 * Resolves `file` under `baseDir` and confirms containment — defense in
 * depth at the `join` site, so an unsafe entry can't escape even if it
 * slipped past validation. Returns null for unsafe/escaping paths.
 */
export function resolveContained(baseDir: string, file: string): string | null {
  if (!isSafeManifestFile(file)) return null;
  const base = resolve(baseDir);
  const resolved = resolve(join(baseDir, file));
  if (resolved !== base && !resolved.startsWith(base + sep)) return null;
  return resolved;
}
