/**
 * Uploads (ROADMAP goal 71): size limit, real content sniffing, a storage
 * driver interface with a contained local-disk driver, and HMAC-signed
 * expiring download URLs.
 *
 * The declared `Content-Type` and file extension are client-controlled and
 * never trusted on their own: the bytes are sniffed, and a file whose magic
 * bytes disagree with what it claims to be is rejected (a `.png` that is
 * really HTML/SVG/PDF is the classic stored-XSS upload).
 *
 * Hardened forms add two more checks before a file is stored: active content
 * (a PDF with JavaScript, launch actions or embedded files; an image that
 * also carries HTML, script or PHP, a polyglot) is refused, and an optional
 * scanner (`scan`, e.g. ClamAV) sees every file first, written to a
 * separate quarantine store when one is given, and deleted from it after.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { TenantScopeError, type TenantScope } from './tenancy';
import { withWriteAccess } from './write-access';

export type SniffedType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'application/pdf';

const EXTENSIONS: Record<SniffedType, string[]> = {
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
};

function startsWith(b: Uint8Array, sig: number[], offset = 0): boolean {
  if (b.length < offset + sig.length) return false;
  return sig.every((v, i) => b[offset + i] === v);
}

/** Detects the type from magic bytes; `null` when it is none of the supported types. */
export function sniffContentType(bytes: Uint8Array): SniffedType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif';
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  return null;
}

export class UploadError extends Error {
  readonly code: 'too_large' | 'empty' | 'unsupported_type' | 'type_mismatch' | 'not_allowed' | 'active_content' | 'infected';
  readonly status: number;
  constructor(code: UploadError['code'], message: string) {
    super(message);
    this.name = 'UploadError';
    this.code = code;
    this.status = code === 'too_large' ? 413 : code === 'infected' ? 422 : 415;
    if (code === 'empty') this.status = 400;
  }
}

/** PDF names that run code or carry other files (after `#xx` escapes in names are decoded). */
const PDF_ACTIVE = /\/(JavaScript|JS|Launch|EmbeddedFile|EmbeddedFiles|RichMedia|XFA|SubmitForm|ImportData)\b/;
/**
 * Markup or server code hidden in an image (a polyglot that a misconfigured
 * server might run or render). Patterns long enough not to match random
 * compressed image bytes by chance.
 */
const IMAGE_ACTIVE = /<\s*(script|html|body|svg|iframe|object|embed)\b|<\?php/i;

/**
 * Active content in an allowed file type, or `null`. A heuristic: compressed
 * PDF object streams can still hide names, so use `scan` for real assurance.
 */
export function findActiveContent(bytes: Uint8Array, type: SniffedType): string | null {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  if (type === 'application/pdf') {
    const decoded = text.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
    const m = PDF_ACTIVE.exec(decoded);
    return m ? `PDF contains /${m[1]}` : null;
  }
  const m = IMAGE_ACTIVE.exec(text);
  return m ? `image contains embedded markup or code (${m[0].trim().slice(0, 12)})` : null;
}

/** What a scanner reports: `true`/`{ clean: true }` to accept. */
export type ScanResult = boolean | { clean: boolean; reason?: string };

export interface StoredObject {
  key: string;
  contentType: SniffedType;
  size: number;
}

export interface StorageDriver {
  put(key: string, bytes: Uint8Array, meta: { contentType: SniffedType }): Promise<void>;
  get(key: string): Promise<{ bytes: Uint8Array; contentType: SniffedType } | null>;
  delete(key: string): Promise<void>;
}

const KEY_RE = /^[a-z0-9]{1,64}(\/[a-z0-9]{1,64})*\.(png|jpg|gif|webp|pdf)$/;

/** Storage keys are framework-generated; anything else is refused. */
export function isValidStorageKey(key: unknown): key is string {
  return typeof key === 'string' && key.length <= 256 && KEY_RE.test(key);
}

const EXT_TYPE: Record<string, SniffedType> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf' };

export function memoryStorage(): StorageDriver & { readonly objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key, bytes) {
      if (!isValidStorageKey(key)) throw new Error('invalid storage key');
      objects.set(key, bytes);
    },
    async get(key) {
      if (!isValidStorageKey(key)) return null;
      const bytes = objects.get(key);
      return bytes ? { bytes, contentType: EXT_TYPE[key.split('.').pop()!] } : null;
    },
    async delete(key) {
      objects.delete(key);
    },
  };
}

/**
 * Local-disk driver. Every key resolves inside `root` (validated key
 * grammar + a resolved-path containment check, so neither `..` nor an
 * absolute path can escape). In production the app needs the right to write
 * there: `fs:write:./data` for `data/uploads`.
 */
export function localDiskStorage(root: string): StorageDriver & { pathFor(key: string): string } {
  const base = resolve(root);
  const pathFor = (key: string): string => {
    if (!isValidStorageKey(key)) throw new Error(`invalid storage key: ${JSON.stringify(key)}`);
    const full = resolve(base, ...key.split('/'));
    if (!full.startsWith(base + sep)) throw new Error('storage key escapes the storage root');
    return full;
  };
  return {
    pathFor,
    async put(key, bytes) {
      const p = pathFor(key);
      await withWriteAccess(root, async () => {
        await mkdir(dirname(p), { recursive: true });
        await writeFile(p, bytes, { flag: 'wx' });
      });
    },
    async get(key) {
      let p: string;
      try { p = pathFor(key); } catch { return null; }
      try {
        return { bytes: new Uint8Array(await readFile(p)), contentType: EXT_TYPE[key.split('.').pop()!] };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      }
    },
    async delete(key) {
      const p = pathFor(key);
      await withWriteAccess(root, () => rm(p, { force: true }));
    },
  };
}

// ── One folder per tenant (ROADMAP-5 goal 530) ──────────────────────────────

const TENANT_FOLDER = /^t[0-9a-f]{40}(?=\/)/;

/** The folder that holds the files of a tenant: a digest, so a key does not name the customer. */
export function tenantFolder(tenant: TenantScope): string {
  return `t${createHash('sha256').update(tenant.tenantId).digest('hex').slice(0, 40)}`;
}

/** Whether `key` may be used by `tenant`: a key in another tenant's folder, or in nobody's, may not. */
function belongsTo(key: string, tenant: TenantScope): boolean {
  return key.startsWith(`${tenantFolder(tenant)}/`);
}

/**
 * The files of one tenant: a view of `storage` that finds, writes and deletes
 * nothing outside its folder. The keys are those of `createUploader({ tenant })`.
 */
export function tenantStorage(storage: StorageDriver, tenant: TenantScope): StorageDriver {
  return {
    async put(key, bytes, meta) {
      if (!belongsTo(key, tenant)) throw new TenantScopeError('this storage key is not in the folder of the tenant');
      await storage.put(key, bytes, meta);
    },
    async get(key) {
      return belongsTo(key, tenant) ? storage.get(key) : null;
    },
    async delete(key) {
      if (belongsTo(key, tenant)) await storage.delete(key);
    },
  };
}

export interface UploadOptions {
  storage: StorageDriver;
  /** Whose files these are: they are stored in the tenant's own folder. `accept(file, { tenant })` says it per file. */
  tenant?: TenantScope;
  /** Maximum size in bytes (default 5 MiB). */
  maxBytes?: number;
  /** Allowed sniffed types (default: all supported image types, no PDF). */
  allow?: SniffedType[];
  /** Key prefix, e.g. a folder per kind of file (`[a-z0-9]` segments). For tenants use `tenant`. */
  prefix?: string;
  /** Accept PDFs with JavaScript, launch actions or embedded files (default: refused). */
  allowActivePdf?: boolean;
  /**
   * Virus or content scanner (e.g. ClamAV): runs on every file before it is
   * stored; a file it does not report clean is refused with `infected`.
   */
  scan?: (file: { key: string; bytes: Uint8Array; contentType: SniffedType; name?: string }) => ScanResult | Promise<ScanResult>;
  /**
   * Where a file waits while `scan` runs (a scanner that reads from storage).
   * The file is deleted from it after the scan, clean or not.
   */
  quarantine?: StorageDriver;
}

export interface IncomingFile {
  name?: string;
  /** Client-declared MIME type (checked against the sniffed type when present). */
  type?: string;
  bytes: Uint8Array;
}

/** Accepts `File`/`Blob` from `request.formData()` or raw bytes. */
async function toIncoming(file: IncomingFile | Blob): Promise<IncomingFile> {
  if (typeof Blob !== 'undefined' && file instanceof Blob) {
    return { name: (file as File).name, type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) };
  }
  return file as IncomingFile;
}

export function createUploader(options: UploadOptions) {
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const allow = new Set<SniffedType>(options.allow ?? ['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
  if (options.prefix !== undefined && !/^[a-z0-9]{1,64}(\/[a-z0-9]{1,64})*$/.test(options.prefix)) {
    throw new Error('upload prefix must be lowercase alphanumeric segments');
  }
  return {
    /** Validates and stores a file; throws `UploadError` on rejection. */
    async accept(input: IncomingFile | Blob, of: { tenant?: TenantScope } = {}): Promise<StoredObject> {
      if (typeof Blob !== 'undefined' && input instanceof Blob && input.size > maxBytes) {
        throw new UploadError('too_large', `file exceeds ${maxBytes} bytes`);
      }
      const file = await toIncoming(input);
      if (file.bytes.byteLength === 0) throw new UploadError('empty', 'empty file');
      if (file.bytes.byteLength > maxBytes) throw new UploadError('too_large', `file exceeds ${maxBytes} bytes`);
      const sniffed = sniffContentType(file.bytes);
      if (!sniffed) throw new UploadError('unsupported_type', 'unrecognised file content');
      if (!allow.has(sniffed)) throw new UploadError('not_allowed', `${sniffed} uploads are not allowed`);
      const declared = file.type?.split(';')[0].trim().toLowerCase();
      if (declared && declared !== 'application/octet-stream' && declared !== sniffed && !(declared === 'image/jpg' && sniffed === 'image/jpeg')) {
        throw new UploadError('type_mismatch', `declared ${declared} but content is ${sniffed}`);
      }
      const ext = file.name?.includes('.') ? file.name.split('.').pop()!.toLowerCase() : undefined;
      if (ext && !EXTENSIONS[sniffed].includes(ext)) {
        throw new UploadError('type_mismatch', `extension .${ext} does not match ${sniffed} content`);
      }
      const active = sniffed === 'application/pdf' && options.allowActivePdf ? null : findActiveContent(file.bytes, sniffed);
      if (active) throw new UploadError('active_content', active);
      const tenant = of.tenant ?? options.tenant;
      const key = `${tenant ? `${tenantFolder(tenant)}/` : ''}${options.prefix ? `${options.prefix}/` : ''}${randomBytes(16).toString('hex')}.${EXTENSIONS[sniffed][0]}`;
      if (options.scan) {
        const qKey = `quarantine/${key}`;
        if (options.quarantine) await options.quarantine.put(qKey, file.bytes, { contentType: sniffed });
        let verdict: ScanResult;
        try {
          verdict = await options.scan({ key: options.quarantine ? qKey : key, bytes: file.bytes, contentType: sniffed, name: file.name });
        } finally {
          if (options.quarantine) await options.quarantine.delete(qKey);
        }
        const clean = typeof verdict === 'boolean' ? verdict : verdict.clean;
        if (!clean) throw new UploadError('infected', typeof verdict === 'object' && verdict.reason ? verdict.reason : 'the file did not pass the scan');
      }
      await options.storage.put(key, file.bytes, { contentType: sniffed });
      return { key, contentType: sniffed, size: file.bytes.byteLength };
    },
  };
}

// ── Signed download URLs ────────────────────────────────────────────────────

function sign(secret: string, key: string, exp: number, tenant?: TenantScope): string {
  return createHmac('sha256', secret).update(`pledge-download|${key}|${exp}${tenant ? `|${tenant.tenantId}` : ''}`).digest('base64url');
}

/**
 * `/files/<key>?exp=<unix>&sig=<hmac>` — valid until `exp`; any change to
 * the key or expiry invalidates the signature. With `tenant` the link works
 * only for people of that tenant (`downloadHandler({ tenant })`): passed on to
 * another customer, it opens nothing. A file in a tenant's folder is only
 * signed for that tenant.
 */
export function signDownloadUrl(
  key: string,
  opts: { secret: string; expiresInSeconds?: number; basePath?: string; now?: number; tenant?: TenantScope },
): string {
  if (!isValidStorageKey(key)) throw new Error('invalid storage key');
  if (TENANT_FOLDER.test(key) && !(opts.tenant && belongsTo(key, opts.tenant))) {
    throw new TenantScopeError(opts.tenant ? 'this file belongs to another tenant' : 'this file belongs to a tenant: pass { tenant } to sign a link for it');
  }
  if (!opts.secret || opts.secret.length < 32) throw new Error('download URL secret must be at least 32 characters');
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  const exp = now + (opts.expiresInSeconds ?? 300);
  const base = (opts.basePath ?? '/files').replace(/\/+$/, '');
  return `${base}/${key}?exp=${exp}&sig=${sign(opts.secret, key, exp, opts.tenant)}`;
}

/** Returns the storage key when `url` carries a valid, unexpired signature. */
export function verifyDownloadUrl(url: string | URL, opts: { secret: string; basePath?: string; now?: number; tenant?: TenantScope }): string | null {
  const u = typeof url === 'string' ? new URL(url, 'http://local.invalid') : url;
  const base = (opts.basePath ?? '/files').replace(/\/+$/, '');
  if (!u.pathname.startsWith(`${base}/`)) return null;
  const key = u.pathname.slice(base.length + 1);
  const exp = Number(u.searchParams.get('exp'));
  const sig = u.searchParams.get('sig') ?? '';
  if (!isValidStorageKey(key) || !Number.isSafeInteger(exp)) return null;
  if (TENANT_FOLDER.test(key) && !(opts.tenant && belongsTo(key, opts.tenant))) return null;
  if (exp < Math.floor((opts.now ?? Date.now()) / 1000)) return null;
  const expected = Buffer.from(sign(opts.secret, key, exp, opts.tenant));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return key;
}

/**
 * Request handler serving signed downloads with safe headers. `tenant` is the
 * tenant of the person who opens the link, from the session (null: signed out).
 */
export function downloadHandler(storage: StorageDriver, opts: { secret: string; basePath?: string; tenant?: (request: Request) => TenantScope | null | Promise<TenantScope | null> }) {
  return async (request: Request): Promise<Response> => {
    const tenant = await opts.tenant?.(request);
    if (opts.tenant && !tenant) return new Response('Forbidden', { status: 403 });
    const key = verifyDownloadUrl(new URL(request.url), { secret: opts.secret, basePath: opts.basePath, ...(tenant ? { tenant } : {}) });
    if (!key) return new Response('Forbidden', { status: 403 });
    const obj = await storage.get(key);
    if (!obj) return new Response('Not Found', { status: 404 });
    return new Response(obj.bytes as unknown as BodyInit, {
      headers: {
        'content-type': obj.contentType,
        'x-content-type-options': 'nosniff',
        'content-disposition': obj.contentType === 'application/pdf' ? 'attachment' : 'inline',
        'cache-control': 'private, no-store',
        'content-security-policy': "default-src 'none'; sandbox",
      },
    });
  };
}
