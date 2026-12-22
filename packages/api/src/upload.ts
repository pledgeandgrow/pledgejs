import { writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { safePath } from 'pledgestack-shared';
import { readLimitedBody, BodyTooLargeError } from 'pledgestack-shared/limited-body';
import { randomBytes } from 'node:crypto';

/**
 * Common file magic bytes (signatures) for verifying that uploaded file
 * content matches its claimed MIME type. The browser's Content-Type header
 * is trivially spoofed, so we verify the actual file bytes server-side.
 */
const MAGIC_BYTES: Record<string, number[]> = {
  'image/jpeg': [0xFF, 0xD8, 0xFF],
  'image/png': [0x89, 0x50, 0x4E, 0x47],
  'image/gif': [0x47, 0x49, 0x46, 0x38],
  'application/pdf': [0x25, 0x50, 0x44, 0x46], // %PDF
};

/**
 * Extensions a stored file may get for each verified MIME type. The stored
 * extension decides how the static server labels the file, so it must come
 * from the checked type, never from the client's file name: `x.html` sent
 * as `image/png` with PNG magic bytes would otherwise be served as
 * `text/html` from the site's own origin (stored XSS).
 */
const TYPE_EXTENSIONS: Record<string, string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'image/svg+xml': ['svg'],
  'application/pdf': ['pdf'],
  'text/plain': ['txt'],
  'text/csv': ['csv'],
};

/**
 * Types accepted when `allowedTypes` is not given: raster images whose
 * content is verified by signature. SVG (active content), text and CSV have
 * no signature and are accepted only when listed in `allowedTypes`.
 */
const DEFAULT_ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Types with no binary signature, checked by content heuristics instead. */
const TEXTUAL_TYPES = new Set(['image/svg+xml', 'text/plain', 'text/csv']);

/**
 * The extension to store `name` under, given its verified MIME `type`:
 * the client's extension when it is one of the type's own, else the
 * type's canonical one. Types with no entry get no extension at all, so a
 * client-chosen `.html`/`.js`/`.php` can never decide how the file is served.
 */
function storedExtension(name: string, type: string): string {
  const raw = (name.includes('.') ? name.split('.').pop() ?? '' : '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 16);
  const lower = raw.toLowerCase();
  const known = TYPE_EXTENSIONS[type];
  if (known) return known.includes(lower) ? lower : known[0];
  return '';
}

/** The MIME type the file's bytes identify by signature (binary formats only). */
function sniffType(buffer: Buffer): string | null {
  if (matchesMagicBytes(buffer, 'image/webp')) return 'image/webp';
  for (const type of Object.keys(MAGIC_BYTES)) {
    if (matchesMagicBytes(buffer, type)) return type;
  }
  return null;
}

/**
 * The verified type of an upload. A recognised signature wins over the
 * client's claim. Without one, a claimed signature type (e.g. image/png) is
 * a spoof and a textual type must pass its content check; any other type is
 * taken as claimed (and must be explicitly allowed by the caller).
 */
function verifiedType(buffer: Buffer, claimed: string, fileName: string): string {
  const sniffed = sniffType(buffer);
  if (sniffed) return sniffed;
  const hasSignature = claimed in MAGIC_BYTES || claimed === 'image/webp';
  if (hasSignature || (TEXTUAL_TYPES.has(claimed) && !matchesMagicBytes(buffer, claimed))) {
    throw new Error(`File ${fileName}: content does not match claimed type ${claimed}`);
  }
  return claimed;
}

/**
 * Verifies that file content matches the claimed MIME type.
 *
 * WebP is a RIFF container — `RIFF` alone also matches WAV and AVI, so the
 * four-byte "WEBP" form-type code at offset 8 must be checked too. Previously
 * only the generic RIFF header was verified, letting any RIFF file (e.g. a
 * .wav) pass as image/webp.
 *
 * SVG/text formats have no binary signature; for SVG we at least require the
 * content to look like XML/SVG markup so arbitrary binaries can't claim the
 * type.
 */
function matchesMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (mimeType === 'image/webp') {
    // RIFF<4-byte size>WEBP
    return (
      buffer.length >= 12 &&
      buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
      buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
    );
  }

  if (mimeType === 'image/svg+xml') {
    // No magic bytes — require XML-ish content with an <svg element so a
    // renamed binary can't claim to be an SVG.
    const head = buffer.subarray(0, 4096).toString('utf-8').trimStart();
    return head.startsWith('<') && /<svg[\s>]/i.test(head);
  }

  if (mimeType === 'text/plain' || mimeType === 'text/csv') {
    // No signature — but the content should at least be valid UTF-8 text,
    // not arbitrary binary. Reject NUL bytes (a strong binary indicator).
    return !buffer.includes(0x00);
  }

  const magic = MAGIC_BYTES[mimeType];
  if (!magic) return true; // Unknown type — nothing to verify against
  if (buffer.length < magic.length) return false;
  return magic.every((byte, i) => buffer[i] === byte);
}

export interface UploadOptions {
  /** Max file size in bytes (default: 10MB) */
  maxSize?: number;
  /**
   * Allowed MIME types, checked against the type verified from the file's
   * content (default: image/png, image/jpeg, image/gif, image/webp). SVG,
   * text/plain and text/csv are accepted only when listed here; any other
   * listed type has no content check and is stored without an extension.
   */
  allowedTypes?: string[];
  /** Upload directory (default: 'public/uploads') */
  uploadDir?: string;
  /**
   * Generate unique filename (default: true). With `false` the sanitized
   * original name is used; an existing file is never overwritten (a random
   * suffix is added instead).
   */
  uniqueNames?: boolean;
  /** Max number of files (default: 10) */
  maxFiles?: number;
}

export interface UploadResult {
  filename: string;
  originalName: string;
  size: number;
  mimeType: string;
  path: string;
}

/** Allowance for multipart boundaries, headers and non-file fields. */
const MULTIPART_OVERHEAD_BYTES = 256 * 1024;

/**
 * Parses multipart form data while counting bytes as they arrive, aborting
 * the read (and cancelling the upstream body) once `limit` is exceeded so an
 * oversized upload is never fully buffered.
 */
async function parseFormDataLimited(request: Request, limit: number): Promise<FormData> {
  try {
    return await readLimitedBody(request, limit, (bounded) => bounded.formData());
  } catch (err) {
    if (err instanceof BodyTooLargeError) throw new Error(`Upload too large: exceeds ${limit} bytes`);
    throw err;
  }
}

/**
 * Write `buffer` under `filename` in `uploadDir` without ever replacing an
 * existing file (`wx`). On a name clash a random suffix is added before the
 * extension.
 */
async function writeNew(uploadDir: string, filename: string, buffer: Buffer): Promise<{ filename: string; filepath: string }> {
  for (let attempt = 0; ; attempt++) {
    let name = filename;
    if (attempt > 0) {
      const dot = filename.lastIndexOf('.');
      const suffix = `-${randomBytes(4).toString('hex')}`;
      name = dot > 0 ? `${filename.slice(0, dot)}${suffix}${filename.slice(dot)}` : `${filename}${suffix}`;
    }
    // ROADMAP goal 37: the write target is a SafePath inside uploadDir
    // (throws PathEscapeError rather than writing outside it).
    const filepath = safePath(uploadDir, name);
    await mkdir(dirname(filepath), { recursive: true });
    try {
      await writeFile(filepath, buffer, { flag: 'wx' });
      return { filename: name, filepath };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 5) throw err;
    }
  }
}

export async function handleUpload(
  request: Request,
  options: UploadOptions = {},
): Promise<UploadResult[]> {
  const {
    maxSize = 10 * 1024 * 1024,
    allowedTypes = DEFAULT_ALLOWED_TYPES,
    uploadDir = 'public/uploads',
    uniqueNames = true,
    maxFiles = 10,
  } = options;

  // Bound the request body BEFORE parsing. request.formData() buffers the
  // entire body, so a 5GB upload would be fully read into memory before any
  // per-file size check ran. The cap covers all allowed files plus multipart
  // framing overhead; it is enforced on Content-Length up front and again
  // on the byte stream as it is consumed (Content-Length can lie/be absent).
  const totalCap = maxSize * maxFiles + MULTIPART_OVERHEAD_BYTES;
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > totalCap) {
    throw new Error(`Upload too large: exceeds ${totalCap} bytes`);
  }
  const formData = await parseFormDataLimited(request, totalCap);
  const files = formData.getAll('file').filter((v): v is File => v instanceof File);

  if (files.length === 0) {
    throw new Error('No files uploaded');
  }
  if (files.length > maxFiles) {
    throw new Error(`Too many files: max ${maxFiles}`);
  }

  await mkdir(uploadDir, { recursive: true });

  const results: UploadResult[] = [];

  for (const file of files) {
    if (file.size > maxSize) {
      throw new Error(`File ${file.name} exceeds max size of ${maxSize} bytes`);
    }

    const buffer = Buffer.from(await file.arrayBuffer());

    // The browser-supplied Content-Type is trivially spoofed — an attacker
    // can upload a malicious file with a benign MIME type — so the type that
    // is allow-listed, stored and reported is the one verified from the bytes.
    const type = verifiedType(buffer, file.type, file.name);
    if (!allowedTypes.includes(type)) {
      throw new Error(`File type ${type || 'unknown'} not allowed`);
    }

    let filename = file.name;
    // Alphanumeric only (so it can never escape uploadDir) and tied to the
    // verified type (so it can't turn an "image" into served HTML).
    const ext = storedExtension(file.name, type);
    if (uniqueNames) {
      // Random, not derived from name+timestamp: same-named files in one
      // request (same millisecond) used to collide and overwrite each other.
      const hash = randomBytes(12).toString('hex');
      filename = ext ? `${hash}.${ext}` : hash;
    } else {
      // Sanitize filename to prevent path traversal
      const safe = file.name.replace(/[/\\]/g, '_').replace(/\.\./g, '_');
      // No dots left in the stem: "x.html.zip" must never be stored as "x.html".
      const stem = (safe.includes('.') ? safe.slice(0, safe.lastIndexOf('.')) : safe).replace(/\./g, '_') || 'file';
      filename = ext ? `${stem}.${ext}` : stem;
    }

    const written = await writeNew(uploadDir, filename, buffer);

    results.push({
      filename: written.filename,
      originalName: file.name,
      size: file.size,
      mimeType: type,
      path: written.filepath,
    });
  }

  return results;
}
