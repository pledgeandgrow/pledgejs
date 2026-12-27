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

/** CONTRACT §1/§5: pledgejs requires route manifest v2 (pledgepack ≥ 0.5.0). */
export const EXPECTED_MANIFEST_SCHEMA_VERSION = 2;
/** CONTRACT-V3 §4: newest manifest this adapter understands. */
export const LATEST_MANIFEST_SCHEMA_VERSION = 3;

/** CONTRACT-V3 §4 `entries[id]`. */
export interface ManifestEntryV3 {
  kind: 'runtime' | 'route' | 'island';
  file: string;
  integrity: string;
  bytes: number;
  gzip: number;
  brotli: number;
  imports: string[];
  css: string[];
}
export interface ManifestRouteV3 extends ManifestRouteV2 {
  entries: string[];
  preload: string[];
  js_transfer: { raw: number; gzip: number; brotli: number };
}
export interface ManifestV3 extends Omit<ManifestV2, 'schema_version' | 'routes'> {
  schema_version: 3;
  entries: Record<string, ManifestEntryV3>;
  routes: ManifestRouteV3[];
  server?: { entries: Record<string, { file: string; capabilities: string[] }>; externals: string[] };
  assets?: Array<{ file: string; integrity: string; bytes: number; routes: string[] }>;
  lazy?: Record<string, string>;
  licenses_file?: string;
  /** CONTRACT-V3 §4 / ROADMAP-2 goal 123: import map for stable chunk hashes.
   * `@pp-chunk/<name>` → `client/<name>.<hash>.js` plus per-file integrity. */
  import_map?: {
    imports: Record<string, string>;
    integrity: Record<string, string>;
  };
}

/** CONTRACT §5 additions over v1. */
export interface ManifestClientAsset {
  file: string;
  integrity: string;
  bytes: number;
  kind: string;
}
export interface ManifestRouteV2 {
  path: string;
  file: string;
  client_assets: ManifestClientAsset[];
  js_bytes: number;
  capabilities: string[];
}
export interface ManifestV2 {
  schema_version: 2;
  pledgepack_version?: string;
  routes: ManifestRouteV2[];
  csp: { script_hashes: string[]; style_hashes: string[] };
  build: { inputs_hash: string; reproducible: boolean; policy_hash: string };
  capabilities_report: Record<string, string[]>;
  [v1Field: string]: unknown;
}

/** SRI value: `sha256|sha384|sha512-<base64>`. */
const SRI_RE = /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/;
/** CSP hash source as written in the manifest (without quotes). */
const CSP_HASH_RE = /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/;
const CAPABILITY_RE = /^(fs(:(read|write)(:.+)?)?|net(:[^\s:]+(:\d{1,5})?)?|process|env|eval|db)$/;

/** Validates the v2-only fields (§5); pushes into errors. */
function checkV2Fields(m: Record<string, unknown>, errors: string[]): void {
  if (m.pledgepack_version !== undefined && typeof m.pledgepack_version !== 'string') {
    errors.push('"pledgepack_version" must be a string');
  }
  const routes = m.routes;
  if (!Array.isArray(routes)) {
    errors.push('manifest v2 requires a "routes" array');
  } else {
    routes.forEach((r, i) => {
      if (typeof r !== 'object' || r === null) { errors.push(`"routes"[${i}] is not an object`); return; }
      const e = r as Record<string, unknown>;
      if (typeof e.path !== 'string' || !e.path.startsWith('/')) errors.push(`"routes"[${i}].path must be an absolute URL path`);
      if (!isSafeManifestFile(e.file)) errors.push(`"routes"[${i}].file is not a safe relative path: ${JSON.stringify(e.file)?.slice(0, 120)}`);
      if (!Number.isInteger(e.js_bytes) || (e.js_bytes as number) < 0) errors.push(`"routes"[${i}].js_bytes must be a non-negative integer`);
      if (!Array.isArray(e.capabilities) || !e.capabilities.every((c) => typeof c === 'string' && CAPABILITY_RE.test(c))) {
        errors.push(`"routes"[${i}].capabilities must be an array of contract capabilities`);
      }
      if (!Array.isArray(e.client_assets)) {
        errors.push(`"routes"[${i}].client_assets must be an array`);
      } else {
        e.client_assets.forEach((a, j) => {
          const at = `"routes"[${i}].client_assets[${j}]`;
          if (typeof a !== 'object' || a === null) { errors.push(`${at} is not an object`); return; }
          const x = a as Record<string, unknown>;
          if (!isSafeManifestFile(x.file)) errors.push(`${at}.file is not a safe relative path`);
          if (typeof x.integrity !== 'string' || !SRI_RE.test(x.integrity)) errors.push(`${at}.integrity is not an SRI hash`);
          if (!Number.isInteger(x.bytes) || (x.bytes as number) < 0) errors.push(`${at}.bytes must be a non-negative integer`);
          if (typeof x.kind !== 'string') errors.push(`${at}.kind must be a string`);
        });
      }
    });
  }
  const csp = m.csp as Record<string, unknown> | undefined;
  if (typeof csp !== 'object' || csp === null) {
    errors.push('manifest v2 requires a "csp" object');
  } else {
    for (const k of ['script_hashes', 'style_hashes'] as const) {
      const list = csp[k];
      if (!Array.isArray(list) || !list.every((h) => typeof h === 'string' && CSP_HASH_RE.test(h))) {
        errors.push(`"csp".${k} must be an array of sha256/384/512 hash sources`);
      }
    }
  }
  const build = m.build as Record<string, unknown> | undefined;
  if (typeof build !== 'object' || build === null) {
    errors.push('manifest v2 requires a "build" object');
  } else {
    if (typeof build.inputs_hash !== 'string' || !CSP_HASH_RE.test(build.inputs_hash)) errors.push('"build".inputs_hash must be a sha256-… hash');
    if (typeof build.policy_hash !== 'string' || !CSP_HASH_RE.test(build.policy_hash)) errors.push('"build".policy_hash must be a sha256-… hash');
    if (typeof build.reproducible !== 'boolean') errors.push('"build".reproducible must be a boolean');
  }
  const report = m.capabilities_report;
  if (typeof report !== 'object' || report === null || Array.isArray(report)) {
    errors.push('manifest v2 requires a "capabilities_report" object');
  } else {
    for (const [k, v] of Object.entries(report)) {
      if (!Array.isArray(v) || !v.every((c) => typeof c === 'string' && CAPABILITY_RE.test(c))) {
        errors.push(`"capabilities_report"[${JSON.stringify(k).slice(0, 80)}] must be an array of capabilities`);
      }
    }
  }
}

const NON_NEG_INT = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;

/** Validates the CONTRACT-V3 §4 additions; pushes into errors. */
function checkV3Fields(m: Record<string, unknown>, errors: string[]): void {
  const entries = m.entries;
  if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) {
    errors.push('manifest v3 requires an "entries" object');
  } else {
    for (const [id, raw] of Object.entries(entries)) {
      const at = `"entries"[${JSON.stringify(id).slice(0, 80)}]`;
      if (typeof raw !== 'object' || raw === null) { errors.push(`${at} is not an object`); continue; }
      const e = raw as Record<string, unknown>;
      if (!['runtime', 'route', 'island'].includes(e.kind as string)) errors.push(`${at}.kind is unknown`);
      if (!isSafeManifestFile(e.file)) errors.push(`${at}.file is not a safe relative path`);
      if (typeof e.integrity !== 'string' || !SRI_RE.test(e.integrity)) errors.push(`${at}.integrity is not an SRI hash`);
      for (const k of ['bytes', 'gzip', 'brotli'] as const) if (!NON_NEG_INT(e[k])) errors.push(`${at}.${k} must be a non-negative integer`);
      for (const k of ['imports', 'css'] as const) {
        if (!Array.isArray(e[k]) || !(e[k] as unknown[]).every(isSafeManifestFile)) errors.push(`${at}.${k} must be an array of safe relative paths`);
      }
    }
  }
  const ids = new Set(typeof entries === 'object' && entries ? Object.keys(entries) : []);
  if (Array.isArray(m.routes)) {
    m.routes.forEach((r, i) => {
      if (typeof r !== 'object' || r === null) return;
      const e = r as Record<string, unknown>;
      const at = `"routes"[${i}]`;
      if (!Array.isArray(e.entries) || !e.entries.every((x) => typeof x === 'string' && ids.has(x))) errors.push(`${at}.entries must list ids present in "entries"`);
      if (!Array.isArray(e.preload) || !e.preload.every(isSafeManifestFile)) errors.push(`${at}.preload must be an array of safe relative paths`);
      const t = e.js_transfer as Record<string, unknown> | undefined;
      if (!t || !NON_NEG_INT(t.raw) || !NON_NEG_INT(t.gzip) || !NON_NEG_INT(t.brotli)) errors.push(`${at}.js_transfer must hold raw/gzip/brotli byte counts`);
      else if (t.raw !== e.js_bytes) errors.push(`${at}.js_transfer.raw must equal js_bytes`);
    });
  }
  const server = m.server as Record<string, unknown> | undefined;
  if (server !== undefined) {
    const se = server?.entries as Record<string, unknown> | undefined;
    if (typeof se !== 'object' || se === null) errors.push('"server".entries must be an object');
    else for (const [id, v] of Object.entries(se)) {
      const x = v as Record<string, unknown> | null;
      if (!x || !isSafeManifestFile(x.file) || !String(x.file).startsWith('server/')) errors.push(`"server".entries[${JSON.stringify(id).slice(0, 80)}].file must be under server/`);
      if (!x || !Array.isArray(x.capabilities) || !x.capabilities.every((c) => typeof c === 'string' && CAPABILITY_RE.test(c))) errors.push(`"server".entries[${JSON.stringify(id).slice(0, 80)}].capabilities must be contract capabilities`);
    }
  }
  const lazy = m.lazy;
  if (lazy !== undefined) {
    if (typeof lazy !== 'object' || lazy === null) errors.push('"lazy" must be an object');
    else for (const [f, h] of Object.entries(lazy)) if (!isSafeManifestFile(f) || typeof h !== 'string' || !SRI_RE.test(h)) errors.push('"lazy" must map safe paths to SRI hashes');
  }
  const im = m.import_map;
  if (im !== undefined) {
    if (typeof im !== 'object' || im === null || Array.isArray(im)) {
      errors.push('"import_map" must be an object');
    } else {
      const imports = im.imports as Record<string, unknown> | undefined;
      if (imports !== undefined) {
        if (typeof imports !== 'object' || imports === null || Array.isArray(imports)) {
          errors.push('"import_map".imports must be an object');
        } else {
          for (const [spec, url] of Object.entries(imports)) {
            if (typeof spec !== 'string' || !spec.startsWith('@pp-chunk/')) errors.push(`"import_map".imports key ${JSON.stringify(spec)} must start with @pp-chunk/`);
            if (typeof url !== 'string' || !isSafeManifestFile(url)) errors.push(`"import_map".imports[${JSON.stringify(spec)}] must be a safe relative path`);
          }
        }
      }
      const integrity = im.integrity as Record<string, unknown> | undefined;
      if (integrity !== undefined) {
        if (typeof integrity !== 'object' || integrity === null || Array.isArray(integrity)) {
          errors.push('"import_map".integrity must be an object');
        } else {
          for (const [url, h] of Object.entries(integrity)) {
            if (!isSafeManifestFile(url) || typeof h !== 'string' || !SRI_RE.test(h)) errors.push(`"import_map".integrity key ${JSON.stringify(url)} must map to an SRI hash`);
          }
        }
      }
    }
  }
}

/**
 * CSP sources from a validated v2 manifest, quoted for a header
 * (`'sha256-…'`). ROADMAP goal 38/56, CONTRACT §6.
 */
export function manifestCspSources(manifest: Pick<ManifestV2, 'csp'>): { scriptHashes: string[]; styleHashes: string[] } {
  const q = (h: string) => `'${h}'`;
  return {
    scriptHashes: (manifest.csp?.script_hashes ?? []).filter((h) => CSP_HASH_RE.test(h)).map(q),
    styleHashes: (manifest.csp?.style_hashes ?? []).filter((h) => CSP_HASH_RE.test(h)).map(q),
  };
}

/** Every capability any route was built with (ROADMAP goals 46–47). */
export function manifestCapabilities(manifest: Pick<ManifestV2, 'routes'>): string[] {
  const all = new Set<string>();
  for (const r of manifest.routes ?? []) for (const c of r.capabilities ?? []) all.add(c);
  return [...all].sort();
}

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
    const msg =
      'no schema_version field — produced by a PledgePack older than contract v2; ' +
      'pledgejs requires manifest v2 (pledgepack >= 0.5.0)';
    if (opts.strict) errors.push(msg);
    else warnings.push(msg);
  } else if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 0) {
    errors.push(`schema_version must be a non-negative integer, got ${JSON.stringify(schemaVersion)}`);
  } else if (schemaVersion === LATEST_MANIFEST_SCHEMA_VERSION) {
    checkV2Fields(m, errors);
    checkV3Fields(m, errors);
  } else if (schemaVersion > LATEST_MANIFEST_SCHEMA_VERSION) {
    const msg =
      `schema_version ${schemaVersion} is newer than this adapter understands ` +
      `(${LATEST_MANIFEST_SCHEMA_VERSION}) — the manifest was built by an incompatible ` +
      'PledgePack; upgrade pledgestack-bundler-pledgepack or rebuild with a matching version';
    if (opts.strict) errors.push(msg);
    else warnings.push(`${msg}; proceeding cautiously`);
  } else if (schemaVersion < EXPECTED_MANIFEST_SCHEMA_VERSION) {
    const msg =
      `schema_version ${schemaVersion} is older than required (${EXPECTED_MANIFEST_SCHEMA_VERSION}) — ` +
      'rebuild with pledgepack >= 0.5.0';
    if (opts.strict) errors.push(msg);
    else warnings.push(msg);
  } else {
    checkV2Fields(m, errors);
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
