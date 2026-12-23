/**
 * Sends a file from `public/`: whole, compressed, or the byte range asked for.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { addVary, compressBuffer, isCompressibleType, MIN_COMPRESS_BYTES, negotiateEncoding, type ContentEncoding } from './http-encoding';
import { parseRange, rangeStillValid } from './http-range';

export interface PublicFile {
  path: string;
  size: number;
  mtimeMs: number;
  contentType: string;
  /** Complete headers of the plain 200 answer. */
  headers: Record<string, string | string[]>;
  /** The bytes, when the caller read them already. */
  content?: Buffer;
  compress: boolean;
}

/** Larger files are streamed as they are: compressing them would hold them in memory. */
const MAX_COMPRESS_BYTES = 4 * 1024 * 1024;
/** Compressed copies kept, in bytes over all files. The oldest go first. */
const MAX_KEPT_BYTES = 32 * 1024 * 1024;

const kept = new Map<string, Promise<Buffer>>();
const keptSizes = new Map<string, number>();
let keptBytes = 0;

function forget(key: string): void {
  kept.delete(key);
  keptBytes -= keptSizes.get(key) ?? 0;
  keptSizes.delete(key);
}

/** The compressed file: made once per version, also when many ask at the same moment. */
function compressedFile(file: PublicFile, encoding: ContentEncoding): Promise<Buffer> {
  const key = `${encoding}\0${file.path}\0${file.size}\0${file.mtimeMs}`;
  const known = kept.get(key);
  if (known) {
    kept.delete(key);
    kept.set(key, known);
    return known;
  }
  const made = (async () => compressBuffer(file.content ?? (await readFile(file.path)), encoding, 'static'))();
  kept.set(key, made);
  made.then((out) => {
    if (kept.get(key) !== made) return;
    keptSizes.set(key, out.length);
    keptBytes += out.length;
    for (const oldest of kept.keys()) {
      if (keptBytes <= MAX_KEPT_BYTES) break;
      forget(oldest);
    }
  }, () => forget(key));
  return made;
}

export async function sendPublicFile(req: IncomingMessage, res: ServerResponse, file: PublicFile): Promise<void> {
  const { headers } = file;
  const head = req.method === 'HEAD';

  const range = !head && rangeStillValid(req.headers['if-range'] as string | undefined, file.mtimeMs) ? parseRange(req.headers.range, file.size) : null;
  headers['Accept-Ranges'] = 'bytes';
  if (range === 'unsatisfiable') {
    res.writeHead(416, { 'Content-Range': `bytes */${file.size}`, 'Content-Length': '0', 'X-Content-Type-Options': 'nosniff' });
    res.end();
    return;
  }

  if (file.compress && file.size >= MIN_COMPRESS_BYTES && file.size <= MAX_COMPRESS_BYTES && isCompressibleType(file.contentType)) {
    addVary(headers, 'Accept-Encoding');
    const encoding = range ? null : negotiateEncoding(req.headers['accept-encoding'] as string | undefined, ['br', 'gzip']);
    if (encoding) {
      const body = await compressedFile(file, encoding);
      headers['Content-Encoding'] = encoding;
      headers['Content-Length'] = String(body.length);
      delete headers['Accept-Ranges'];
      res.writeHead(200, headers);
      res.end(head ? undefined : body);
      return;
    }
  }

  if (range) {
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${file.size}`;
    headers['Content-Length'] = String(range.end - range.start + 1);
  }
  const status = range ? 206 : 200;
  if (head || file.content) {
    res.writeHead(status, headers);
    res.end(head ? undefined : range ? file.content!.subarray(range.start, range.end + 1) : file.content);
    return;
  }
  await new Promise<void>((resolve) => {
    const stream = createReadStream(file.path, range ? { start: range.start, end: range.end } : {});
    stream.once('open', () => {
      res.writeHead(status, headers);
      stream.pipe(res);
    });
    stream.once('error', (err) => {
      console.error('[pledgestack] Static file read failed:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
        res.end('Internal Server Error');
      } else res.destroy();
      resolve();
    });
    stream.once('end', () => resolve());
    res.once('close', () => { stream.destroy(); resolve(); });
  });
}
